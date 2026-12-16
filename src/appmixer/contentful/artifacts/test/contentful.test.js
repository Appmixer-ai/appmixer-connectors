'use strict';

const assert = require('assert');

const lib = require('../../lib');
const auth = require('../../auth');
const SCHEMAS = require('../../schemas.json');
const CreateEntry = require('../../core/CreateEntry/CreateEntry');
const UpdateEntry = require('../../core/UpdateEntry/UpdateEntry');
const PublishEntry = require('../../core/PublishEntry/PublishEntry');
const DeleteEntry = require('../../core/DeleteEntry/DeleteEntry');
const FindEntries = require('../../core/FindEntries/FindEntries');
const CreateAsset = require('../../core/CreateAsset/CreateAsset');
const ListContentTypes = require('../../core/ListContentTypes/ListContentTypes');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const NewEntry = require('../../core/NewEntry/NewEntry');
const UpdatedEntry = require('../../core/UpdatedEntry/UpdatedEntry');
const EntryPublished = require('../../core/EntryPublished/EntryPublished');
const AssetPublished = require('../../core/AssetPublished/AssetPublished');

class CancelError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CancelError';
    }
}

const SPACE = 'https://api.contentful.com/spaces/space1';
const SECRET = 'a'.repeat(64);

const createContext = ({
    content = {}, properties = {}, state = {}, responses = [], auth: account, webhook,
    headers = { 'X-Appmixer-Webhook-Secret': SECRET }
} = {}) => {

    if (webhook) {
        state = { secret: SECRET, ...state };
    }
    const context = {
        auth: account || { accessToken: 'token-1', spaceId: 'space1', region: 'us' },
        config: {},
        properties,
        state: { ...state },
        componentId: 'component-1',
        flowId: 'flow-1',
        messages: webhook ? { webhook: { content: { data: webhook, headers } } } : { in: { content } },
        CancelError,
        requests: [],
        sent: [],
        cache: {},
        async httpRequest(options) {
            this.requests.push(options);
            const next = responses.length ? responses.shift() : { data: {} };
            if (next instanceof Error) {
                throw next;
            }
            return { status: 200, headers: {}, ...next };
        },
        async sendJson(data, port) {
            this.sent.push({ data, port });
        },
        async log() {},
        async lock() {
            return { async unlock() {} };
        },
        staticCache: {
            get: async key => context.cache[key],
            set: async (key, value) => {
                context.cache[key] = value;
            }
        },
        async saveState(newState) {
            this.state = { ...newState };
        },
        async loadState() {
            return this.state;
        },
        getWebhookUrl() {
            return 'https://api.appmixer.example/flows/flow-1/components/component-1';
        },
        response(body, status) {
            this.responded = true;
            this.responseStatus = status || 200;
        }
    };
    return context;
};

const httpError = (status, data = {}, headers = {}) => Object.assign(new Error('Request failed with status code ' + status), {
    response: { status, data, headers }
});

const LOCALES = { data: { items: [{ code: 'de-DE', default: false }, { code: 'en-US', default: true }] } };

const rawEntry = (sys = {}, fields = { title: { 'en-US': 'Hello' } }) => ({
    sys: {
        id: 'entry1',
        type: 'Entry',
        version: 1,
        createdAt: '2026-11-20T14:42:00.384Z',
        updatedAt: '2026-11-20T14:42:00.384Z',
        contentType: { sys: { type: 'Link', linkType: 'ContentType', id: 'blogPost' } },
        environment: { sys: { type: 'Link', linkType: 'Environment', id: 'master' } },
        space: { sys: { type: 'Link', linkType: 'Space', id: 'space1' } },
        ...sys
    },
    fields,
    metadata: { tags: [{ sys: { type: 'Link', linkType: 'Tag', id: 'featured' } }] }
});

describe('Contentful', function() {

    describe('lib', function() {

        it('sends the token as a Bearer token', function() {
            assert.deepStrictEqual(lib.authHeaders({ accessToken: ' tok \n' }), { Authorization: 'Bearer tok' });
        });

        it('maps the region to the CMA origin and refuses anything else', function() {
            assert.strictEqual(lib.apiOrigin(''), 'https://api.contentful.com');
            assert.strictEqual(lib.apiOrigin(undefined), 'https://api.contentful.com');
            assert.strictEqual(lib.apiOrigin('us'), 'https://api.contentful.com');
            assert.strictEqual(lib.apiOrigin('eu'), 'https://api.eu.contentful.com');
            for (const bad of ['evil.example/x?', 'EU', 'api.contentful.com', 'toString']) {
                assert.throws(() => lib.apiOrigin(bad), /Invalid Contentful region/);
            }
        });

        it('makes no request when the stored space ID would change the path', async function() {
            const context = createContext({ auth: { accessToken: 't', spaceId: '../users/me' } });
            await assert.rejects(lib.request(context, { path: '/environments' }), CancelError);
            assert.strictEqual(context.requests.length, 0);
        });

        it('refuses IDs that would change a URL path', function() {
            const context = createContext();
            assert.strictEqual(lib.requireId(context, 'en-US', 'Locale'), 'en-US');
            for (const bad of ['a/b', '../x', 'a?b', 'a b', 'x'.repeat(65)]) {
                assert.throws(() => lib.requireId(context, bad, 'Entry ID'), CancelError);
            }
        });

        it('auth.js checks region and space before calling the API', async function() {
            const context = createContext();
            Object.assign(context, { accessToken: 't', spaceId: 'space1', region: 'evil.example/x?' });
            await assert.rejects(auth.definition.validate(context), /Invalid Contentful region/);
            Object.assign(context, { region: 'us', spaceId: 'a/b' });
            await assert.rejects(auth.definition.validate(context), /Invalid Contentful Space ID/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('auth.js names the account after the space', async function() {
            const context = createContext({ responses: [{ data: { name: 'Marketing site' } }] });
            Object.assign(context, { accessToken: 't', spaceId: 'space1', region: 'eu' });
            const profile = await auth.definition.requestProfileInfo(context);
            assert.strictEqual(profile.name, 'Marketing site (space1)');
            assert.strictEqual(context.requests[0].url, 'https://api.eu.contentful.com/spaces/space1');
            assert.strictEqual(context.requests[0].headers.Authorization, 'Bearer t');
        });

        it('retries a 429 after X-Contentful-RateLimit-Reset', async function() {
            const context = createContext({
                responses: [httpError(429, {}, { 'x-contentful-ratelimit-reset': '0' }), { data: { ok: 1 } }]
            });
            const { data } = await lib.request(context, { path: '/environments' });
            assert.deepStrictEqual(data, { ok: 1 });
            assert.strictEqual(context.requests.length, 2);
        });

        it('derives the publishing status from the versions', function() {
            assert.strictEqual(lib.entityStatus({ version: 1 }), 'draft');
            assert.strictEqual(lib.entityStatus({ version: 3, publishedVersion: 2 }), 'published');
            assert.strictEqual(lib.entityStatus({ version: 5, publishedVersion: 2 }), 'changed');
            assert.strictEqual(lib.entityStatus({ version: 5, archivedVersion: 4 }), 'archived');
        });

        it('emits the entry in the shape the output schema declares', function() {
            const entry = lib.toEntry(rawEntry({ version: 3, publishedVersion: 2, publishedAt: '2026-11-21T09:15:31.120Z' }));
            assert.strictEqual(entry.status, 'published');
            assert.strictEqual(entry.contentTypeId, 'blogPost');
            assert.deepStrictEqual(entry.tags, ['featured']);
            for (const key of Object.keys(entry)) {
                assert.ok(SCHEMAS.entry.properties[key], 'undeclared output field ' + key);
            }
            for (const key of SCHEMAS.entry.required) {
                assert.ok(entry[key] !== undefined, 'missing required field ' + key);
            }
        });

        it('emits the asset with an https URL in the requested locale', function() {
            const asset = lib.toAsset({
                sys: { id: 'a1', version: 2, createdAt: 'x', updatedAt: 'y' },
                fields: {
                    title: { 'en-US': 'Logo', 'de-DE': 'Logo DE' },
                    file: { 'de-DE': { url: '//images.ctfassets.net/s/a1/t/logo-de.png', fileName: 'logo-de.png', contentType: 'image/png' } }
                }
            }, 'de-DE');
            assert.strictEqual(asset.title, 'Logo DE');
            assert.strictEqual(asset.url, 'https://images.ctfassets.net/s/a1/t/logo-de.png');
            for (const key of Object.keys(asset)) {
                assert.ok(SCHEMAS.asset.properties[key], 'undeclared output field ' + key);
            }
        });
    });

    describe('entries', function() {

        it('Create Entry stores the fields in the default locale and sends the content type header', async function() {
            const context = createContext({
                content: { contentTypeId: 'blogPost', fields: '{"title": "Hello", "views": 3}' },
                responses: [LOCALES, { data: rawEntry() }]
            });
            await CreateEntry.receive(context);
            assert.strictEqual(context.requests[0].url, SPACE + '/environments/master/locales');
            const post = context.requests[1];
            assert.strictEqual(post.method, 'POST');
            assert.strictEqual(post.url, SPACE + '/environments/master/entries');
            assert.strictEqual(post.headers['X-Contentful-Content-Type'], 'blogPost');
            assert.strictEqual(post.headers['Content-Type'], 'application/vnd.contentful.management.v1+json');
            assert.deepStrictEqual(post.data, { fields: { title: { 'en-US': 'Hello' }, views: { 'en-US': 3 } } });
            assert.strictEqual(context.sent[0].data.id, 'entry1');
        });

        it('Create Entry refuses Fields that are not a JSON object', async function() {
            const context = createContext({ content: { contentTypeId: 'blogPost', locale: 'en-US', fields: '[1]' } });
            await assert.rejects(CreateEntry.receive(context), /JSON object/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('Update Entry merges one locale into the current fields with the current version', async function() {
            const current = rawEntry({ version: 7 }, {
                title: { 'en-US': 'Old', 'de-DE': 'Alt' },
                slug: { 'en-US': 'old' },
                note: { 'de-DE': 'bleibt' }
            });
            const context = createContext({
                content: { entryId: 'entry1', locale: 'en-US', fields: { title: 'New', slug: null } },
                responses: [{ data: current }, { data: rawEntry({ version: 8 }) }]
            });
            await UpdateEntry.receive(context);
            const put = context.requests[1];
            assert.strictEqual(put.method, 'PUT');
            assert.strictEqual(put.url, SPACE + '/environments/master/entries/entry1');
            assert.strictEqual(put.headers['X-Contentful-Version'], '7');
            assert.deepStrictEqual(put.data.fields, {
                title: { 'en-US': 'New', 'de-DE': 'Alt' },
                note: { 'de-DE': 'bleibt' }
            });
            assert.deepStrictEqual(context.sent[0], { data: {}, port: 'out' });
        });

        it('Publish Entry publishes the current version', async function() {
            const context = createContext({
                content: { environmentId: 'staging', entryId: 'entry1' },
                responses: [{ data: rawEntry({ version: 4 }) }, { data: rawEntry({ version: 5, publishedVersion: 4 }) }]
            });
            await PublishEntry.receive(context);
            const put = context.requests[1];
            assert.strictEqual(put.url, SPACE + '/environments/staging/entries/entry1/published');
            assert.strictEqual(put.headers['X-Contentful-Version'], '4');
            assert.strictEqual(context.sent[0].data.status, 'published');
        });

        it('Delete Entry unpublishes a published entry first', async function() {
            const context = createContext({
                content: { entryId: 'entry1' },
                responses: [{ data: rawEntry({ version: 3, publishedVersion: 2 }) }, { data: {} }, { status: 204, data: '' }]
            });
            await DeleteEntry.receive(context);
            assert.deepStrictEqual(context.requests.map(r => r.method + ' ' + r.url), [
                'GET ' + SPACE + '/environments/master/entries/entry1',
                'DELETE ' + SPACE + '/environments/master/entries/entry1/published',
                'DELETE ' + SPACE + '/environments/master/entries/entry1'
            ]);
            assert.deepStrictEqual(context.sent[0], { data: {}, port: 'out' });
        });

        it('Find Entries reads one page, newest update first, with the filters', async function() {
            const context = createContext({
                content: {
                    contentTypeId: 'blogPost',
                    query: 'launch',
                    updatedAfter: '2026-11-01T00:00:00Z',
                    searchParameters: '{"fields.slug":"hello-world"}',
                    outputType: 'first'
                },
                responses: [{ data: { total: 1, items: [rawEntry()] } }]
            });
            await FindEntries.receive(context);
            assert.deepStrictEqual(context.requests[0].params, {
                limit: 1000,
                'fields.slug': 'hello-world',
                content_type: 'blogPost',
                query: 'launch',
                'sys.updatedAt[gte]': '2026-11-01T00:00:00.000Z',
                order: '-sys.updatedAt'
            });
            assert.strictEqual(context.sent[0].data.id, 'entry1');
            assert.strictEqual(context.sent[0].data.count, 1);
        });

        it('Find Entries sends notFound when nothing matches', async function() {
            const context = createContext({ content: {}, responses: [{ data: { total: 0, items: [] } }] });
            await FindEntries.receive(context);
            assert.deepStrictEqual(context.sent[0], { data: {}, port: 'notFound' });
        });

        it('the content type picker answers an empty list when the API fails', async function() {
            const context = createContext({ content: {}, properties: { isSource: true }, responses: [httpError(500)] });
            await ListContentTypes.receive(context);
            assert.deepStrictEqual(context.sent[0].data, { result: [], count: 0 });
        });
    });

    describe('assets', function() {

        it('Create Asset creates, processes and waits for the file URL', async function() {
            this.timeout(10000);
            const created = { sys: { id: 'a1', version: 1, createdAt: 'x', updatedAt: 'y' }, fields: {} };
            const processed = {
                sys: { id: 'a1', version: 2, createdAt: 'x', updatedAt: 'y' },
                fields: {
                    title: { 'en-US': 'Logo' },
                    file: { 'en-US': { url: '//images.ctfassets.net/s/a1/t/logo.svg', fileName: 'logo.svg', contentType: 'image/svg+xml' } }
                }
            };
            const context = createContext({
                content: { locale: 'en-US', title: 'Logo', fileUrl: 'https://example.com/img/logo.svg', mimeType: 'image/svg+xml' },
                responses: [{ data: created }, { status: 204, data: '' }, { data: processed }]
            });
            await CreateAsset.receive(context);
            assert.deepStrictEqual(context.requests[0].data.fields.file, {
                'en-US': { contentType: 'image/svg+xml', fileName: 'logo.svg', upload: 'https://example.com/img/logo.svg' }
            });
            assert.strictEqual(context.requests[1].url, SPACE + '/environments/master/assets/a1/files/en-US/process');
            assert.strictEqual(context.requests[1].headers['X-Contentful-Version'], '1');
            assert.strictEqual(context.sent[0].data.url, 'https://images.ctfassets.net/s/a1/t/logo.svg');
        });

        it('Create Asset refuses a File URL that is not http(s)', async function() {
            const context = createContext({ content: { locale: 'en-US', title: 'x', fileUrl: 'file:///etc/passwd', mimeType: 'text/plain' } });
            await assert.rejects(CreateAsset.receive(context), /http\(s\) URL/);
            assert.strictEqual(context.requests.length, 0);
        });
    });

    describe('Make API Call', function() {

        it('resolves paths relative to the space and keeps the API root paths', async function() {
            const context = createContext();
            assert.strictEqual(lib.resolveApiUrl(context, '/environments/master/entries'), SPACE + '/environments/master/entries');
            assert.strictEqual(lib.resolveApiUrl(context, 'environments'), SPACE + '/environments');
            assert.strictEqual(lib.resolveApiUrl(context, '/spaces/other/environments'), 'https://api.contentful.com/spaces/other/environments');
            assert.strictEqual(lib.resolveApiUrl(context, '/organizations'), 'https://api.contentful.com/organizations');
            assert.strictEqual(lib.resolveApiUrl(context, 'https://api.contentful.com/users/me'), 'https://api.contentful.com/users/me');
        });

        it('never sends the token to another host', async function() {
            for (const url of ['https://evil.example/x', '//evil.example/x', 'https://user:pw@api.contentful.com/x', 'http://api.contentful.com/x']) {
                const context = createContext({ content: { url, method: 'GET' } });
                await assert.rejects(MakeApiCall.receive(context), CancelError, url);
                assert.strictEqual(context.requests.length, 0, url);
            }
        });

        it('passes the key-value inputs the Designer stores as JSON strings', async function() {
            const context = createContext({
                content: {
                    url: '/environments/master/locales',
                    method: 'POST',
                    parameters: '{"limit":"1"}',
                    headers: '{"X-Contentful-Version":"2"}',
                    body: '{"name":"x"}'
                },
                responses: [{ status: 201, data: { sys: { id: 'l1' } } }]
            });
            await MakeApiCall.receive(context);
            const req = context.requests[0];
            assert.deepStrictEqual(req.params, { limit: '1' });
            assert.strictEqual(req.headers['X-Contentful-Version'], '2');
            assert.strictEqual(req.headers.Authorization, 'Bearer token-1');
            assert.deepStrictEqual(req.data, { name: 'x' });
            assert.strictEqual(context.sent[0].data.statusCode, 201);
        });
    });

    describe('triggers', function() {

        it('New Entry registers a webhook definition with filters and a secret header', async function() {
            const context = createContext({
                properties: { environmentId: 'master', contentTypeId: 'blogPost' },
                responses: [{ data: { sys: { id: 'wh1' } } }]
            });
            await NewEntry.start(context);
            const post = context.requests[0];
            assert.strictEqual(post.url, SPACE + '/webhook_definitions');
            assert.deepStrictEqual(post.data.topics, ['Entry.create']);
            assert.deepStrictEqual(post.data.filters, [
                { equals: [{ doc: 'sys.environment.sys.id' }, 'master'] },
                { equals: [{ doc: 'sys.contentType.sys.id' }, 'blogPost'] }
            ]);
            assert.strictEqual(post.data.url, context.getWebhookUrl());
            // The Appmixer webhook endpoint answers 415 to Contentful's default vnd.contentful content type.
            assert.deepStrictEqual(post.data.transformation, { contentType: 'application/json' });
            const header = post.data.headers[0];
            assert.strictEqual(header.key, lib.WEBHOOK_SECRET_HEADER);
            assert.strictEqual(header.secret, true);
            assert.strictEqual(context.state.webhookId, 'wh1');
            assert.strictEqual(context.state.secret, header.value);
        });

        it('Updated Entry also listens to auto saves of the web app', async function() {
            const context = createContext({ properties: {}, responses: [{ data: { sys: { id: 'wh1' } } }] });
            await UpdatedEntry.start(context);
            assert.deepStrictEqual(context.requests[0].data.topics, ['Entry.save', 'Entry.auto_save']);
            assert.deepStrictEqual(context.requests[0].data.filters, [{ equals: [{ doc: 'sys.environment.sys.id' }, 'master'] }]);
        });

        it('stop deletes the webhook definition and tolerates a 404', async function() {
            const context = createContext({ state: { webhookId: 'wh1' }, responses: [httpError(404)] });
            await NewEntry.stop(context);
            assert.strictEqual(context.requests[0].method, 'DELETE');
            assert.strictEqual(context.requests[0].url, SPACE + '/webhook_definitions/wh1');
        });

        it('answers 403 and emits nothing without the secret', async function() {
            for (const headers of [{}, { 'X-Appmixer-Webhook-Secret': 'b'.repeat(64) }, { 'X-Appmixer-Webhook-Secret': 'short' }]) {
                const context = createContext({ properties: {}, webhook: rawEntry(), headers });
                await NewEntry.receive(context);
                assert.strictEqual(context.responseStatus, 403);
                assert.strictEqual(context.requests.length, 0);
                assert.strictEqual(context.sent.length, 0);
            }
        });

        it('fails closed when the state has no secret', async function() {
            const context = createContext({ properties: {}, webhook: rawEntry(), state: { secret: undefined } });
            await NewEntry.receive(context);
            assert.strictEqual(context.responseStatus, 403);
            assert.strictEqual(context.sent.length, 0);
        });

        it('reads the entry back and emits it once per published version', async function() {
            const published = rawEntry({ version: 3, publishedVersion: 2 });
            const context = createContext({
                properties: { environmentId: 'master' },
                webhook: JSON.stringify(published),
                responses: [{ data: published }, { data: published }]
            });
            await EntryPublished.receive(context);
            await EntryPublished.receive(context);
            assert.strictEqual(context.requests[0].url, SPACE + '/environments/master/entries/entry1');
            assert.strictEqual(context.sent.length, 1);
            assert.strictEqual(context.sent[0].data.status, 'published');
        });

        it('emits nothing when the entry was deleted before the call arrived', async function() {
            const context = createContext({ properties: {}, webhook: rawEntry(), responses: [httpError(404)] });
            await UpdatedEntry.receive(context);
            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.responseStatus, 200);
        });

        it('Asset Published reads the asset back', async function() {
            const asset = { sys: { id: 'a1', version: 3, publishedVersion: 2, createdAt: 'x', updatedAt: 'y' }, fields: {} };
            const context = createContext({ properties: {}, webhook: asset, responses: [{ data: asset }] });
            await AssetPublished.receive(context);
            assert.strictEqual(context.requests[0].url, SPACE + '/environments/master/assets/a1');
            assert.strictEqual(context.sent[0].data.id, 'a1');
        });

        it('test() emits the newest entry of the content type', async function() {
            const context = createContext({
                properties: { contentTypeId: 'blogPost' },
                responses: [{ data: { items: [rawEntry()] } }]
            });
            await NewEntry.test(context);
            assert.deepStrictEqual(context.requests[0].params, { limit: 1, order: '-sys.createdAt', content_type: 'blogPost' });
            assert.strictEqual(context.sent[0].data.id, 'entry1');
        });
    });
});
