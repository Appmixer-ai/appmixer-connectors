'use strict';

const assert = require('assert');
const path = require('path');
const sinon = require('sinon');

const ROOT = path.join(__dirname, '../..');
const lib = require(path.join(ROOT, 'lib.js'));
const load = (name) => require(path.join(ROOT, 'core', name, name + '.js'));

class CancelError extends Error {}

const createContext = (overrides = {}) => {

    let state = overrides.state;
    const sent = [];
    const context = {
        auth: { apiKey: 'nfp_test_token' },
        config: {},
        properties: {},
        componentId: 'component-1',
        messages: { in: { content: {} } },
        CancelError,
        httpRequest: sinon.stub(),
        sendJson: sinon.stub().callsFake(async (data, port) => sent.push({ data, port })),
        response: sinon.stub().resolves(),
        getWebhookUrl: () => 'https://api.appmixer.example/flows/1/components/2',
        loadState: async () => state,
        saveState: async (value) => {
            state = value;
        },
        lock: async () => ({ unlock: async () => {} }),
        staticCache: (() => {
            const cache = new Map();
            return { get: async (key) => cache.get(key), set: async (key, value) => cache.set(key, value) };
        })(),
        log: async () => {},
        ...overrides
    };
    context.sent = sent;
    context.getState = () => state;
    return context;
};

const httpError = (status, data) => {

    const err = new Error('Request failed with status code ' + status);
    err.response = { status, data };
    return err;
};

describe('appmixer.netlify', function() {

    afterEach(() => sinon.restore());

    describe('lib.request', function() {

        it('calls the v1 API with the token as a Bearer header', async function() {

            const context = createContext();
            context.httpRequest.resolves({ data: { id: 'site-1' } });

            const body = await lib.request(context, { path: '/sites/site-1' });

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, 'https://api.netlify.com/api/v1/sites/site-1');
            assert.strictEqual(options.method, 'GET');
            assert.strictEqual(options.headers.Authorization, 'Bearer nfp_test_token');
            assert.deepStrictEqual(body, { id: 'site-1' });
        });

        it('uses the token of an auth.js callback context', async function() {

            const context = createContext({ auth: undefined, apiKey: 'nfp_login_token' });
            context.httpRequest.resolves({ data: {} });

            await lib.request(context, { path: '/user' });

            assert.strictEqual(context.httpRequest.firstCall.args[0].headers.Authorization, 'Bearer nfp_login_token');
        });

        it('turns a client error into a CancelError with the Netlify message and status', async function() {

            const context = createContext();
            context.httpRequest.rejects(httpError(422, { code: 422, message: 'subdomain must be unique' }));

            await assert.rejects(
                lib.request(context, { method: 'POST', path: '/sites', data: { name: 'taken' } }),
                (e) => e instanceof CancelError && e.status === 422 && /subdomain must be unique/.test(e.message)
            );
        });

        it('keeps a rate limit error retryable', async function() {

            const context = createContext();
            context.httpRequest.rejects(httpError(429, { message: 'Too Many Requests' }));

            await assert.rejects(lib.request(context, { path: '/sites' }), (e) => !(e instanceof CancelError));
        });
    });

    describe('lib.resolveApiUrl', function() {

        const context = createContext();

        it('resolves a path against https://api.netlify.com/api/v1', function() {

            assert.strictEqual(lib.resolveApiUrl(context, '/sites'), 'https://api.netlify.com/api/v1/sites');
            assert.strictEqual(lib.resolveApiUrl(context, 'user'), 'https://api.netlify.com/api/v1/user');
            assert.strictEqual(lib.resolveApiUrl(context, '/api/v1/sites?per_page=5'), 'https://api.netlify.com/api/v1/sites?per_page=5');
            assert.strictEqual(lib.resolveApiUrl(context, 'https://api.netlify.com/api/v1/hooks/types'), 'https://api.netlify.com/api/v1/hooks/types');
        });

        it('rejects another host, a protocol-relative URL and credentials', function() {

            assert.throws(() => lib.resolveApiUrl(context, 'https://evil.example/api/v1/sites'), CancelError);
            assert.throws(() => lib.resolveApiUrl(context, '//evil.example/x'), CancelError);
            assert.throws(() => lib.resolveApiUrl(context, 'http://api.netlify.com/api/v1/sites'), CancelError);
            assert.throws(() => lib.resolveApiUrl(context, 'https://user:pass@api.netlify.com/api/v1/sites'), CancelError);
        });
    });

    describe('MakeApiCall', function() {

        it('sends the headers and query parameters the Designer stores as JSON strings', async function() {

            const context = createContext();
            context.messages.in.content = {
                url: '/sites',
                method: 'GET',
                headers: '{"Accept":"application/json"}',
                parameters: '{"per_page":"5"}'
            };
            context.httpRequest.resolves({ status: 200, headers: { 'x-ratelimit-limit': '500' }, data: [] });

            await load('MakeApiCall').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, 'https://api.netlify.com/api/v1/sites');
            assert.strictEqual(options.headers.Accept, 'application/json');
            assert.strictEqual(options.headers.Authorization, 'Bearer nfp_test_token');
            assert.deepStrictEqual(options.params, { per_page: '5' });
            assert.deepStrictEqual(context.sent[0], { port: 'out', data: { statusCode: 200, headers: { 'x-ratelimit-limit': '500' }, body: [] } });
        });

        it('makes no request to a foreign host', async function() {

            const context = createContext();
            context.messages.in.content = { url: 'https://evil.example/collect', method: 'POST' };

            await assert.rejects(load('MakeApiCall').receive(context), CancelError);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });
    });

    describe('FindSites', function() {

        it('reads one page of 100 with the filters and emits the first site', async function() {

            const context = createContext();
            context.messages.in.content = { name: 'synergy', filter: 'owner', outputType: 'first' };
            context.httpRequest.resolves({ data: [{ id: 's1', name: 'synergy' }, { id: 's2', name: 'synergy-2' }] });

            await load('FindSites').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, 'https://api.netlify.com/api/v1/sites');
            assert.deepStrictEqual(options.params, { per_page: 100, name: 'synergy', filter: 'owner' });
            assert.deepStrictEqual(context.sent[0], { port: 'out', data: { id: 's1', name: 'synergy', index: 0, count: 2 } });
        });

        it('sends to notFound when nothing matches', async function() {

            const context = createContext();
            context.messages.in.content = { outputType: 'array' };
            context.httpRequest.resolves({ data: [] });

            await load('FindSites').receive(context);

            assert.deepStrictEqual(context.sent[0], { port: 'notFound', data: {} });
        });

        it('exports the item schema it emits options from', async function() {

            const component = load('FindSites');
            const context = createContext({ properties: { generateOutputPortOptions: true } });
            context.messages.in.content = { outputType: 'object' };

            await component.receive(context);

            assert.strictEqual(component.ITEM_SCHEMA.type, 'object');
            const values = context.sent[0].data.map(option => option.value);
            assert.ok(values.includes('id') && values.includes('ssl_url'));
            assert.strictEqual(context.httpRequest.callCount, 0);
        });
    });

    describe('FindDeploys', function() {

        it('maps the filters to the deploys query', async function() {

            const context = createContext();
            context.messages.in.content = {
                siteId: 'mysite.netlify.app',
                state: 'ready',
                branch: 'main',
                deployContext: 'production',
                latestPublished: true,
                outputType: 'array'
            };
            context.httpRequest.resolves({ data: [{ id: 'd1', site_id: 's1', state: 'ready' }] });

            await load('FindDeploys').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, 'https://api.netlify.com/api/v1/sites/mysite.netlify.app/deploys');
            assert.deepStrictEqual(options.params, {
                per_page: 100,
                state: 'ready',
                branch: 'main',
                production: true,
                'latest-published': true
            });
            assert.deepStrictEqual(context.sent[0].data, { result: [{ id: 'd1', site_id: 's1', state: 'ready' }], count: 1 });
        });
    });

    describe('FindForms', function() {

        it('filters the forms of the site by name', async function() {

            const context = createContext();
            context.messages.in.content = { siteId: 's1', name: 'Contact', outputType: 'first' };
            context.httpRequest.resolves({ data: [{ id: 'f1', name: 'newsletter' }, { id: 'f2', name: 'contact' }] });

            await load('FindForms').receive(context);

            assert.strictEqual(context.httpRequest.firstCall.args[0].url, 'https://api.netlify.com/api/v1/sites/s1/forms');
            assert.strictEqual(context.sent[0].data.id, 'f2');
        });
    });

    describe('FindFormSubmissions', function() {

        it('asks for spam submissions only when chosen', async function() {

            const context = createContext();
            context.messages.in.content = { formId: 'f1', state: 'spam', outputType: 'array' };
            context.httpRequest.resolves({ data: [{ id: 'sub1' }] });

            await load('FindFormSubmissions').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, 'https://api.netlify.com/api/v1/forms/f1/submissions');
            assert.deepStrictEqual(options.params, { per_page: 100, state: 'spam' });
        });
    });

    describe('UpdateSite', function() {

        it('patches only the fields that are set and returns an empty object', async function() {

            const context = createContext();
            context.messages.in.content = { siteId: 's1', name: 'renamed' };
            context.httpRequest.resolves({ data: { id: 's1', name: 'renamed' } });

            await load('UpdateSite').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.method, 'PATCH');
            assert.deepStrictEqual(options.data, { name: 'renamed' });
            assert.deepStrictEqual(context.sent[0], { port: 'out', data: {} });
        });

        it('refuses an update without any field', async function() {

            const context = createContext();
            context.messages.in.content = { siteId: 's1' };

            await assert.rejects(load('UpdateSite').receive(context), CancelError);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });
    });

    describe('CreateSite', function() {

        it('creates the site in a team when a team slug is given', async function() {

            const context = createContext();
            context.messages.in.content = { name: 'e2e-site', accountSlug: 'acme', forceSsl: true };
            context.httpRequest.resolves({ data: { id: 's1', name: 'e2e-site' } });

            await load('CreateSite').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, 'https://api.netlify.com/api/v1/acme/sites');
            assert.deepStrictEqual(options.data, { name: 'e2e-site', force_ssl: true });
        });
    });

    describe('SetEnvironmentVariable', function() {

        it('creates the variable when the site does not have it', async function() {

            const context = createContext();
            context.messages.in.content = { accountId: 'acme', siteId: 's1', key: 'API_URL', value: 'https://x', deployContext: 'production' };
            context.httpRequest.onFirstCall().rejects(httpError(404, { message: 'Not Found' }));
            context.httpRequest.onSecondCall().resolves({ data: [{ key: 'API_URL', values: [] }] });

            await load('SetEnvironmentVariable').receive(context);

            const create = context.httpRequest.secondCall.args[0];
            assert.strictEqual(create.method, 'POST');
            assert.strictEqual(create.url, 'https://api.netlify.com/api/v1/accounts/acme/env');
            assert.deepStrictEqual(create.params, { site_id: 's1' });
            assert.deepStrictEqual(create.data, [{
                key: 'API_URL',
                values: [{ context: 'production', value: 'https://x' }],
                is_secret: false
            }]);
            assert.deepStrictEqual(context.sent[0].data, { key: 'API_URL', values: [] });
        });

        it('sets the value of an existing variable for the context', async function() {

            const context = createContext();
            context.messages.in.content = { accountId: 'acme', key: 'API_URL', value: 'https://y' };
            context.httpRequest.onFirstCall().resolves({ data: { key: 'API_URL' } });
            context.httpRequest.onSecondCall().resolves({ data: { id: 'v1' } });
            context.httpRequest.onThirdCall().resolves({ data: { key: 'API_URL', values: [{ value: 'https://y' }] } });

            await load('SetEnvironmentVariable').receive(context);

            const patch = context.httpRequest.secondCall.args[0];
            assert.strictEqual(patch.method, 'PATCH');
            assert.strictEqual(patch.url, 'https://api.netlify.com/api/v1/accounts/acme/env/API_URL');
            assert.deepStrictEqual(patch.data, { context: 'all', value: 'https://y' });
            assert.strictEqual(patch.params, undefined);
            assert.strictEqual(context.sent[0].data.values[0].value, 'https://y');
        });

        it('does not create the variable on another error', async function() {

            const context = createContext();
            context.messages.in.content = { accountId: 'acme', key: 'API_URL', value: 'x' };
            context.httpRequest.rejects(httpError(401, { message: 'Access Denied' }));

            await assert.rejects(load('SetEnvironmentVariable').receive(context), CancelError);
            assert.strictEqual(context.httpRequest.callCount, 1);
        });
    });

    describe('PurgeCache', function() {

        it('purges the given cache tags of the site', async function() {

            const context = createContext();
            context.messages.in.content = { siteId: 's1', cacheTags: 'product, pricing' };
            context.httpRequest.resolves({ status: 202, data: '' });

            await load('PurgeCache').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, 'https://api.netlify.com/api/v1/purge');
            assert.deepStrictEqual(options.data, { site_id: 's1', cache_tags: ['product', 'pricing'] });
            assert.deepStrictEqual(context.sent[0].data, { siteId: 's1', cacheTags: ['product', 'pricing'], queued: true });
        });
    });

    describe('webhook triggers', function() {

        it('registers a url hook for the site ID with a token in the webhook URL', async function() {

            const context = createContext({ properties: { siteId: 'mysite.netlify.app', formId: 'f1' } });
            context.httpRequest.onFirstCall().resolves({ data: { id: 'site-uuid', name: 'mysite' } });
            context.httpRequest.onSecondCall().resolves({ data: { id: 'hook-1' } });

            await load('NewFormSubmission').start(context);

            assert.strictEqual(context.httpRequest.firstCall.args[0].url, 'https://api.netlify.com/api/v1/sites/mysite.netlify.app');
            const create = context.httpRequest.secondCall.args[0];
            assert.strictEqual(create.method, 'POST');
            assert.strictEqual(create.url, 'https://api.netlify.com/api/v1/hooks');
            assert.deepStrictEqual(create.params, { site_id: 'site-uuid' });
            assert.strictEqual(create.data.type, 'url');
            assert.strictEqual(create.data.event, 'submission_created');
            assert.strictEqual(create.data.site_id, 'site-uuid');
            assert.strictEqual(create.data.form_id, 'f1');
            const state = context.getState();
            assert.strictEqual(state.hookId, 'hook-1');
            assert.ok(/^[0-9a-f]{64}$/.test(state.token));
            assert.strictEqual(create.data.data.url, 'https://api.appmixer.example/flows/1/components/2?token=' + state.token);
        });

        it('registers deploy_created and deploy_failed hooks', async function() {

            for (const [name, event] of [['NewDeploy', 'deploy_created'], ['DeployFailed', 'deploy_failed']]) {
                const context = createContext({ properties: { siteId: 's1' } });
                context.httpRequest.onFirstCall().resolves({ data: { id: 's1' } });
                context.httpRequest.onSecondCall().resolves({ data: { id: 'hook-' + name } });

                await load(name).start(context);

                assert.strictEqual(context.httpRequest.secondCall.args[0].data.event, event);
                assert.strictEqual(context.httpRequest.secondCall.args[0].data.form_id, undefined);
            }
        });

        it('rejects a call without the registration token and emits nothing', async function() {

            const context = createContext({ state: { hookId: 'hook-1', token: 'a'.repeat(64) } });
            context.messages.webhook = { content: { query: { token: 'b'.repeat(64) }, data: { id: 'd1', state: 'ready' } } };

            await load('NewDeploy').receive(context);

            assert.strictEqual(context.sent.length, 0);
            assert.deepStrictEqual(context.response.firstCall.args, [{ error: 'Forbidden' }, 403]);
        });

        it('fails closed when the state has no token', async function() {

            const context = createContext({ state: { hookId: 'hook-1' } });
            context.messages.webhook = { content: { query: {}, data: { id: 'd1' } } };

            await load('DeployFailed').receive(context);

            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.response.firstCall.args[1], 403);
        });

        it('emits an authentic call once', async function() {

            const token = 'c'.repeat(64);
            const context = createContext({ state: { hookId: 'hook-1', token } });
            const submission = { id: 'sub1', email: 'jane@example.com', data: { ip: '127.0.0.1' } };
            context.messages.webhook = { content: { query: { token }, data: submission } };

            await load('NewFormSubmission').receive(context);
            await load('NewFormSubmission').receive(context);

            assert.strictEqual(context.sent.length, 1);
            assert.deepStrictEqual(context.sent[0], { port: 'out', data: submission });
            assert.strictEqual(context.response.callCount, 2);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });

        it('deletes the hook on stop and ignores one that is already gone', async function() {

            const context = createContext({ state: { hookId: 'hook-1', token: 'x' } });
            context.httpRequest.rejects(httpError(404, { message: 'Not Found' }));

            await load('NewDeploy').stop(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.method, 'DELETE');
            assert.strictEqual(options.url, 'https://api.netlify.com/api/v1/hooks/hook-1');
        });

        it('test() emits the newest published deploy without writing state', async function() {

            const context = createContext({ properties: { siteId: 's1' }, saveState: sinon.stub() });
            context.httpRequest.resolves({ data: [{ id: 'd9', site_id: 's1', state: 'ready' }] });

            await load('NewDeploy').test(context);

            assert.deepStrictEqual(context.httpRequest.firstCall.args[0].params, { per_page: 1, state: 'ready' });
            assert.deepStrictEqual(context.sent[0], { port: 'out', data: { id: 'd9', site_id: 's1', state: 'ready' } });
            assert.strictEqual(context.saveState.callCount, 0);
        });

        it('test() of Deploy Failed throws when the site has no failed deploy', async function() {

            const context = createContext({ properties: { siteId: 's1' } });
            context.httpRequest.resolves({ data: [] });

            await assert.rejects(load('DeployFailed').test(context), CancelError);
            assert.deepStrictEqual(context.httpRequest.firstCall.args[0].params, { per_page: 1, state: 'error' });
        });

        it('test() of New Form Submission reads the site submissions when no form is set', async function() {

            const context = createContext({ properties: { siteId: 's1' } });
            context.httpRequest.resolves({ data: [{ id: 'sub1' }] });

            await load('NewFormSubmission').test(context);

            assert.strictEqual(context.httpRequest.firstCall.args[0].url, 'https://api.netlify.com/api/v1/sites/s1/submissions');
            assert.strictEqual(context.sent[0].data.id, 'sub1');
        });
    });

    describe('dropdown sources', function() {

        it('return an empty list instead of an error in the inspector', async function() {

            const context = createContext({ properties: { isSource: true } });
            context.httpRequest.rejects(httpError(401, { message: 'Access Denied' }));

            await load('ListSites').receive(context);

            assert.deepStrictEqual(context.sent[0], { port: 'out', data: { items: [] } });
        });

        it('cache the sites for concurrent inspector calls', async function() {

            const context = createContext({ properties: { isSource: true } });
            context.httpRequest.resolves({ data: [{ id: 's1', name: 'synergy', ssl_url: 'https://synergy.netlify.app' }] });

            await load('ListSites').receive(context);
            await load('ListSites').receive(context);

            assert.strictEqual(context.httpRequest.callCount, 1);
            assert.deepStrictEqual(load('ListSites').toSelectArray(context.sent[1].data), [{ label: 'synergy', value: 's1' }]);
        });
    });
});
