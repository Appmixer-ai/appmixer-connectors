'use strict';

const assert = require('assert');

const lib = require('../../lib');
const auth = require('../../auth');
const NewPage = require('../../core/NewPage/NewPage');
const UpdatedPage = require('../../core/UpdatedPage/UpdatedPage');
const NewSpace = require('../../core/NewSpace/NewSpace');
const UpdatePage = require('../../core/UpdatePage/UpdatePage');
const AddLabelToPage = require('../../core/AddLabelToPage/AddLabelToPage');
const UploadAttachment = require('../../core/UploadAttachment/UploadAttachment');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const FindContent = require('../../core/FindContent/FindContent');

const CLOUD_ID = '1324a887-45db-1bf4-1e99-ef0ff456d421';
const BASE = 'https://api.atlassian.com/ex/confluence/' + CLOUD_ID;

class CancelError extends Error {}

function createContext({ input = {}, properties = {}, state = {}, profileInfo, responder = () => ({}) } = {}) {
    const context = {
        auth: { accessToken: 'token-1' },
        profileInfo: profileInfo || { cloudId: CLOUD_ID },
        config: {},
        properties,
        messages: { in: { content: input } },
        CancelError,
        requests: [],
        sent: [],
        state: { ...state },
        async httpRequest(options) {
            context.requests.push(options);
            const result = await responder(options);
            if (result instanceof Error) throw result;
            return { status: 200, headers: {}, data: result };
        },
        async sendJson(data, port) {
            context.sent.push({ data, port });
        },
        async saveState(newState) {
            context.state = newState;
        }
    };
    return context;
}

const page = (id, createdAt, number = 1, modifiedAt) => ({
    id: String(id), title: 'Page ' + id, status: 'current', spaceId: '98306', createdAt,
    version: { number, createdAt: modifiedAt || createdAt }
});

describe('confluence', () => {

    describe('lib', () => {

        it('refuses a cloud id that is not a UUID before building a URL', () => {
            const context = createContext({ profileInfo: { cloudId: 'evil.example/x?' } });
            assert.throws(() => lib.v2Url(context, '/pages'), CancelError);
        });

        it('pins MakeApiCall URLs to the connected site', () => {
            const context = createContext();
            assert.strictEqual(lib.resolveApiUrl(context, '/wiki/api/v2/pages'), BASE + '/wiki/api/v2/pages');
            assert.strictEqual(lib.resolveApiUrl(context, 'wiki/api/v2/pages'), BASE + '/wiki/api/v2/pages');
            assert.strictEqual(lib.resolveApiUrl(context, BASE + '/wiki/rest/api/search?cql=x'), BASE + '/wiki/rest/api/search?cql=x');
            for (const bad of [
                'https://evil.example/wiki',
                '//evil.example/wiki',
                'https://api.atlassian.com/ex/jira/' + CLOUD_ID + '/rest/api/3/myself',
                'https://api.atlassian.com/ex/confluence/00000000-0000-0000-0000-000000000000/wiki/api/v2/pages',
                'https://user:pass@api.atlassian.com/ex/confluence/' + CLOUD_ID + '/wiki',
                '/../../jira/' + CLOUD_ID + '/rest/api/3/myself'
            ]) {
                assert.throws(() => lib.resolveApiUrl(context, bad), CancelError, bad);
            }
        });

        it('converts plain text to escaped storage paragraphs', () => {
            const body = lib.toBody(createContext(), 'a < b\n\nsecond & last');
            assert.deepStrictEqual(lib.toBody(createContext(), 'x', 'plain'), { representation: 'storage', value: '<p>x</p>' });
            assert.strictEqual(body.representation, 'storage');
            assert.deepStrictEqual(lib.toBody(createContext(), 'a < b\n\nsecond & last', 'plain').value,
                '<p>a &lt; b</p><p>second &amp; last</p>');
        });

        it('retries a 429 once Retry-After has passed', async function() {

            this.timeout(5000);
            let calls = 0;
            const context = createContext({ responder: () => {
                calls++;
                if (calls === 1) {
                    const err = new Error('429');
                    err.response = { status: 429, headers: { 'retry-after': '1' } };
                    return err;
                }
                return { ok: true };
            } });
            const { data } = await lib.request(context, { method: 'GET', url: BASE + '/wiki/api/v2/pages' });
            assert.deepStrictEqual(data, { ok: true });
            assert.strictEqual(calls, 2);
            assert.strictEqual(context.requests[1].headers.Authorization, 'Bearer token-1');
        });

        it('picks the requested site, or the first Confluence site', () => {
            const sites = [
                { id: 'a', url: 'https://jira-only.atlassian.net', scopes: ['read:jira-work'] },
                { id: 'b', url: 'https://acme.atlassian.net', scopes: ['read:page:confluence'] },
                { id: 'c', url: 'https://other.atlassian.net', scopes: ['read:page:confluence'] }
            ];
            assert.strictEqual(lib.pickSite(sites).id, 'b');
            assert.strictEqual(lib.pickSite(sites, 'other').id, 'c');
            assert.strictEqual(lib.pickSite(sites, 'https://OTHER.atlassian.net/wiki').id, 'c');
            assert.throws(() => lib.pickSite(sites, 'jira-only'));
            assert.throws(() => lib.pickSite([sites[0]]));
        });
    });

    describe('auth', () => {

        it('stores the cloud id of the chosen site', async () => {
            const definition = auth.definition({ clientId: 'id', clientSecret: 'secret' });
            const context = {
                accessToken: 'token-1',
                confluenceSite: 'acme',
                httpRequest: async () => ({ data: [{ id: CLOUD_ID, name: 'Acme', url: 'https://acme.atlassian.net', scopes: ['read:page:confluence'] }] })
            };
            assert.deepStrictEqual(await definition.requestProfileInfo(context),
                { cloudId: CLOUD_ID, name: 'Acme', url: 'https://acme.atlassian.net' });
        });
    });

    describe('NewPage', () => {

        it('baselines on the first tick, then emits only new pages', async () => {
            let results = [page(2, '2026-11-02T00:00:00Z'), page(1, '2026-11-01T00:00:00Z')];
            const responder = () => ({ results, _links: {} });
            const context = createContext({ responder });
            await NewPage.tick(context);
            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.requests[0].params.sort, '-created-date');

            results = [page(3, '2026-11-03T00:00:00Z'), ...results];
            await NewPage.tick(context);
            assert.deepStrictEqual(context.sent.map(s => s.data.id), ['3']);
        });

        it('keeps the state on an empty answer', async () => {
            let results = [page(1, '2026-11-01T00:00:00Z')];
            const context = createContext({ responder: () => ({ results, _links: {} }) });
            await NewPage.tick(context);
            results = [];
            await NewPage.tick(context);
            results = [page(1, '2026-11-01T00:00:00Z')];
            await NewPage.tick(context);
            assert.strictEqual(context.sent.length, 0);
        });

        it('does not fire an older page pulled onto a truncated result page', async () => {
            let results = [page(3, '2026-11-03T00:00:00Z'), page(2, '2026-11-02T00:00:00Z')];
            const context = createContext({ responder: () => ({ results, _links: { next: '/wiki/api/v2/pages?cursor=x' } }) });
            await NewPage.tick(context);
            // page 3 is deleted: page 1 (older than the floor) moves onto the page.
            results = [page(2, '2026-11-02T00:00:00Z'), page(1, '2026-11-01T00:00:00Z')];
            await NewPage.tick(context);
            assert.strictEqual(context.sent.length, 0);
        });

        it('test() emits the newest page without writing state', async () => {
            const context = createContext({ responder: () => ({ results: [page(9, '2026-11-09T00:00:00Z')], _links: {} }) });
            context.saveState = () => { throw new Error('no state writes'); };
            await NewPage.test(context);
            assert.strictEqual(context.sent[0].data.id, '9');
            assert.strictEqual(context.requests[0].params.limit, 1);
        });
    });

    describe('UpdatedPage', () => {

        it('emits a page whose version grew, not new pages', async () => {
            let results = [page(1, '2026-11-01T00:00:00Z', 1)];
            const context = createContext({ responder: () => ({ results, _links: {} }) });
            await UpdatedPage.tick(context);
            results = [page(2, '2026-11-02T00:00:00Z', 1), page(1, '2026-11-01T00:00:00Z', 2, '2026-11-02T01:00:00Z')];
            await UpdatedPage.tick(context);
            assert.deepStrictEqual(context.sent.map(s => [s.data.id, s.data.version.number]), [['1', 2]]);
            await UpdatedPage.tick(context);
            assert.strictEqual(context.sent.length, 1);
        });
    });

    describe('NewSpace', () => {

        it('emits spaces created after the first tick', async () => {
            let results = [{ id: '20', key: 'B' }, { id: '10', key: 'A' }];
            const context = createContext({ responder: () => ({ results, _links: {} }) });
            await NewSpace.tick(context);
            results = [{ id: '30', key: 'C' }, ...results];
            await NewSpace.tick(context);
            assert.deepStrictEqual(context.sent.map(s => s.data.key), ['C']);
        });
    });

    describe('UpdatePage', () => {

        it('sends the current version + 1 and keeps the body when only the title changes', async () => {
            const context = createContext({
                input: { pageId: '55', title: 'New title' },
                responder: (options) => options.method === 'GET'
                    ? { id: '55', title: 'Old', version: { number: 4 }, body: { storage: { value: '<p>x</p>' } } }
                    : { id: '55', title: 'New title', version: { number: 5 } }
            });
            await UpdatePage.receive(context);
            const put = context.requests[1];
            assert.strictEqual(put.method, 'PUT');
            assert.deepStrictEqual(put.data, {
                id: '55', status: 'current', title: 'New title',
                body: { representation: 'storage', value: '<p>x</p>' },
                version: { number: 5 }
            });
        });

        it('turns a 409 into a clear error', async () => {
            const context = createContext({
                input: { pageId: '55', body: 'x', bodyFormat: 'plain' },
                responder: (options) => {
                    if (options.method === 'GET') return { id: '55', title: 'Old', version: { number: 1 } };
                    const err = new Error('409');
                    err.response = { status: 409, data: { message: 'approval required' } };
                    return err;
                }
            });
            await assert.rejects(
                UpdatePage.receive(context),
                (err) => err instanceof CancelError && /approval/.test(err.message)
            );
        });
    });

    describe('AddLabelToPage', () => {

        it('posts a global label through the v1 API', async () => {
            const context = createContext({
                input: { pageId: '55', label: ' planning ' },
                responder: () => ({ results: [
                    { id: '1', name: 'other', prefix: 'global', label: 'other' },
                    { id: '2', name: 'planning', prefix: 'global', label: 'planning' }
                ] })
            });
            await AddLabelToPage.receive(context);
            assert.strictEqual(context.requests[0].url, BASE + '/wiki/rest/api/content/55/label');
            assert.deepStrictEqual(context.requests[0].data, [{ prefix: 'global', name: 'planning' }]);
            assert.strictEqual(context.sent[0].data.id, '2');
        });
    });

    describe('UploadAttachment', () => {

        it('sends multipart with the XSRF header and file content', async () => {
            const context = createContext({
                input: { pageId: '55', fileId: 'f1', comment: 'hi' },
                responder: () => ({ results: [{ id: 'att1', title: 'a.txt', extensions: { mediaType: 'text/plain', fileSize: 5 }, _links: { download: '/download/a.txt' } }], _links: { base: 'https://acme.atlassian.net/wiki' } })
            });
            context.getFileInfo = async () => ({ filename: 'a"b.txt', contentType: 'text/plain' });
            context.loadFile = async () => Buffer.from('hello');
            await UploadAttachment.receive(context);
            const req = context.requests[0];
            assert.strictEqual(req.headers['X-Atlassian-Token'], 'nocheck');
            assert.match(req.headers['Content-Type'], /^multipart\/form-data; boundary=/);
            const body = req.data.toString();
            assert.match(body, /filename="a_b.txt"/);
            assert.match(body, /\r\n\r\nhello\r\n/);
            assert.match(body, /name="minorEdit"\r\n\r\nfalse/);
            assert.strictEqual(context.sent[0].data.downloadUrl, 'https://acme.atlassian.net/wiki/download/a.txt');
        });
    });

    describe('MakeApiCall', () => {

        it('passes Designer key-value headers and parameters', async () => {
            const context = createContext({
                input: { url: '/wiki/api/v2/pages', method: 'GET', headers: '{"X-Test":"1"}', parameters: '{"limit":"5"}' },
                responder: () => ({ results: [] })
            });
            await MakeApiCall.receive(context);
            const req = context.requests[0];
            assert.strictEqual(req.url, BASE + '/wiki/api/v2/pages');
            assert.strictEqual(req.headers['X-Test'], '1');
            assert.strictEqual(req.headers.Authorization, 'Bearer token-1');
            assert.deepStrictEqual(req.params, { limit: '5' });
            assert.strictEqual(context.sent[0].data.statusCode, 200);
        });

        it('makes no request for a foreign host', async () => {
            const context = createContext({ input: { url: 'https://evil.example/x', method: 'GET' } });
            await assert.rejects(MakeApiCall.receive(context), CancelError);
            assert.strictEqual(context.requests.length, 0);
        });
    });

    describe('FindContent', () => {

        it('maps CQL results and sends notFound for none', async () => {
            let results = [{ content: { id: '55', type: 'page' }, title: 'T', entityType: 'content', url: '/spaces/X/pages/55', resultGlobalContainer: { title: 'Eng' } }];
            const context = createContext({ input: { cql: 'type = page', outputType: 'first' }, responder: () => ({ results, _links: { base: 'https://acme.atlassian.net/wiki' } }) });
            await FindContent.receive(context);
            assert.strictEqual(context.requests[0].params.limit, 100);
            assert.deepStrictEqual(context.sent[0].data, {
                id: '55', type: 'page', entityType: 'content', title: 'T', excerpt: undefined,
                url: 'https://acme.atlassian.net/wiki/spaces/X/pages/55', spaceName: 'Eng', lastModified: undefined, index: 0, count: 1
            });
            results = [];
            await FindContent.receive(context);
            assert.strictEqual(context.sent[1].port, 'notFound');
        });
    });
});
