'use strict';

const assert = require('assert');
const sinon = require('sinon');

const lib = require('../../lib');
const CreateTimeEntry = require('../../core/CreateTimeEntry/CreateTimeEntry');
const UpdateTimeEntry = require('../../core/UpdateTimeEntry/UpdateTimeEntry');
const StopTimer = require('../../core/StopTimer/StopTimer');
const FindTimeEntries = require('../../core/FindTimeEntries/FindTimeEntries');
const FindWorkspaces = require('../../core/FindWorkspaces/FindWorkspaces');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const NewTimeEntry = require('../../core/NewTimeEntry/NewTimeEntry');
const ListProjects = require('../../core/ListProjects/ListProjects');

class CancelError extends Error {}

const USER = { id: 'user1', name: 'Jane', email: 'jane@example.com', activeWorkspace: 'ws-active' };

function createContext({ input = {}, properties = {}, auth = { apiKey: 'secret-key', region: 'global' }, http } = {}) {

    const cache = new Map();
    const context = {
        auth,
        config: {},
        properties,
        messages: { in: { content: input } },
        CancelError,
        flowDescriptor: {},
        componentId: 'c1',
        httpRequest: http || sinon.stub().callsFake(async options => {
            if (options.url.endsWith('/api/v1/user')) {
                return { data: USER };
            }
            return { data: {} };
        }),
        sendJson: sinon.stub().resolves(),
        response: sinon.stub().resolves(),
        log: sinon.stub().resolves(),
        saveState: sinon.stub().resolves(),
        loadState: sinon.stub().resolves({}),
        getWebhookUrl: () => 'https://hooks.example/abc',
        lock: sinon.stub().resolves({ unlock: sinon.stub().resolves() }),
        staticCache: {
            get: async key => cache.get(key),
            set: async (key, value) => { cache.set(key, value); }
        }
    };
    return context;
}

describe('clockify lib', () => {

    it('maps regions to fixed hosts and rejects others', () => {

        assert.strictEqual(lib.apiOrigin(), 'https://api.clockify.me');
        assert.strictEqual(lib.apiOrigin('global'), 'https://api.clockify.me');
        assert.strictEqual(lib.apiOrigin('euc1'), 'https://euc1.clockify.me');
        assert.throws(() => lib.apiOrigin('evil.example'), /Invalid Clockify region/);
    });

    it('repeats array query parameters and drops empty values', () => {

        assert.strictEqual(lib.buildQuery({ tags: ['a', 'b'], description: '', 'page-size': 200 }), 'tags=a&tags=b&page-size=200');
    });

    it('formats dates without milliseconds in UTC', () => {

        const context = createContext();
        assert.strictEqual(lib.toClockifyDate(context, '2026-12-01T10:00:00.123+01:00', 'Start'), '2026-12-01T09:00:00Z');
        assert.throws(() => lib.toClockifyDate(context, 'not a date', 'Start'), CancelError);
    });

    it('pins MakeApiCall URLs to the Clockify host of the account', () => {

        const context = createContext();
        assert.strictEqual(lib.resolveApiUrl(context, '/v1/user'), 'https://api.clockify.me/api/v1/user');
        assert.strictEqual(lib.resolveApiUrl(context, 'v1/workspaces'), 'https://api.clockify.me/api/v1/workspaces');
        assert.strictEqual(lib.resolveApiUrl(context, '/api/v1/user'), 'https://api.clockify.me/api/v1/user');
        assert.strictEqual(lib.resolveApiUrl(context, 'https://api.clockify.me/api/v1/user'), 'https://api.clockify.me/api/v1/user');
        assert.throws(() => lib.resolveApiUrl(context, 'https://attacker.example/api/v1/user'), CancelError);
        assert.throws(() => lib.resolveApiUrl(context, '//attacker.example/x'), CancelError);
        const eu = createContext({ auth: { apiKey: 'k', region: 'euc1' } });
        assert.strictEqual(lib.resolveApiUrl(eu, '/v1/user'), 'https://euc1.clockify.me/api/v1/user');
        assert.throws(() => lib.resolveApiUrl(eu, 'https://api.clockify.me/api/v1/user'), CancelError);
    });

    it('turns API errors into readable messages', async () => {

        const http = sinon.stub().rejects({ response: { status: 400, data: { message: 'Start is required', code: 501 } } });
        const context = createContext({ http });
        await assert.rejects(lib.apiRequest(context, { path: '/v1/user' }), /Clockify API error 400: Start is required/);
    });
});

describe('clockify webhook authentication', () => {

    function webhookContext(headers, secret = 'token-123') {

        const context = createContext();
        context.state = secret ? { secret } : {};
        context.messages = { webhook: { content: { headers, data: { id: 'te1' } } } };
        return context;
    }

    it('accepts the token of the registration', () => {

        assert.strictEqual(lib.isAuthenticWebhook(webhookContext({ 'clockify-signature': 'token-123' })), true);
        assert.strictEqual(lib.isAuthenticWebhook(webhookContext({ 'Clockify-Signature': 'token-123' })), true);
    });

    it('fails closed', () => {

        assert.strictEqual(lib.isAuthenticWebhook(webhookContext({ 'clockify-signature': 'other' })), false);
        assert.strictEqual(lib.isAuthenticWebhook(webhookContext({})), false);
        assert.strictEqual(lib.isAuthenticWebhook(webhookContext({ 'clockify-signature': 'token-123' }, null)), false);
    });

    it('trigger emits only authentic calls', async () => {

        const forged = webhookContext({ 'clockify-signature': 'nope' });
        await NewTimeEntry.receive(forged);
        assert.strictEqual(forged.sendJson.callCount, 0);
        assert.strictEqual(forged.response.firstCall.args[1], 403);

        const real = webhookContext({ 'clockify-signature': 'token-123' });
        await NewTimeEntry.receive(real);
        assert.deepStrictEqual(real.sendJson.firstCall.args, [{ id: 'te1' }, 'out']);
    });

    it('registers the webhook on the workspace and keeps the token', async () => {

        const http = sinon.stub().callsFake(async options => {
            if (options.url.endsWith('/api/v1/user')) {
                return { data: USER };
            }
            return { data: { id: 'wh1', authToken: 'tok' } };
        });
        const context = createContext({ http, properties: {} });
        await NewTimeEntry.start(context);
        const call = http.getCalls().find(c => c.args[0].method === 'POST').args[0];
        assert.strictEqual(call.url, 'https://api.clockify.me/api/v1/workspaces/ws-active/webhooks');
        assert.strictEqual(call.data.webhookEvent, 'NEW_TIME_ENTRY');
        assert.strictEqual(call.data.triggerSourceType, 'WORKSPACE_ID');
        assert.deepStrictEqual(call.data.triggerSource, ['ws-active']);
        assert.strictEqual(call.headers['X-Api-Key'], 'secret-key');
        assert.deepStrictEqual(context.saveState.firstCall.args[0], { webhookId: 'wh1', secret: 'tok', workspaceId: 'ws-active' });
    });
});

describe('clockify components', () => {

    it('CreateTimeEntry starts a timer when End is empty and uses the active workspace', async () => {

        const context = createContext({ input: { start: '2026-12-01T09:00:00Z', description: 'Work', tagIds: 't1,t2', billable: '' } });
        await CreateTimeEntry.receive(context);
        const call = context.httpRequest.getCalls().find(c => c.args[0].method === 'POST').args[0];
        assert.strictEqual(call.url, 'https://api.clockify.me/api/v1/workspaces/ws-active/time-entries');
        assert.deepStrictEqual(call.data, { start: '2026-12-01T09:00:00Z', description: 'Work', tagIds: ['t1', 't2'] });
    });

    it('UpdateTimeEntry keeps current values of empty fields', () => {

        const context = createContext();
        const current = {
            description: 'Old', projectId: 'p1', taskId: 'k1', tagIds: ['t1'], billable: true, type: 'REGULAR',
            timeInterval: { start: '2026-12-01T09:00:00Z', end: '2026-12-01T10:00:00Z' }
        };
        const body = UpdateTimeEntry.buildBody(context, current, { description: 'New', billable: 'false' });
        assert.deepStrictEqual(body, {
            start: '2026-12-01T09:00:00Z', end: '2026-12-01T10:00:00Z', billable: false,
            description: 'New', projectId: 'p1', taskId: 'k1', tagIds: ['t1'], type: 'REGULAR'
        });
    });

    it('StopTimer reports a missing timer', async () => {

        const http = sinon.stub().callsFake(async options => {
            if (options.url.endsWith('/api/v1/user')) {
                return { data: USER };
            }
            throw { response: { status: 404, data: { message: 'Not found' } } };
        });
        const context = createContext({ http, input: { workspaceId: 'ws1' } });
        await assert.rejects(StopTimer.receive(context), CancelError);
        const call = http.getCalls().find(c => c.args[0].method === 'PATCH').args[0];
        assert.strictEqual(call.url.split('?')[0], 'https://api.clockify.me/api/v1/workspaces/ws1/user/user1/time-entries');
    });

    it('FindTimeEntries sends filters and routes empty results to notFound', async () => {

        const http = sinon.stub().callsFake(async options => {
            if (options.url.endsWith('/api/v1/user')) {
                return { data: USER };
            }
            return { data: [] };
        });
        const context = createContext({ http, input: { workspaceId: 'ws1', tagIds: ['a', 'b'], inProgress: true, outputType: 'array' } });
        await FindTimeEntries.receive(context);
        const url = http.lastCall.args[0].url;
        assert.ok(url.startsWith('https://api.clockify.me/api/v1/workspaces/ws1/user/user1/time-entries?'));
        assert.ok(url.includes('tags=a&tags=b'));
        assert.ok(url.includes('in-progress=true'));
        assert.ok(url.includes('page-size=200'));
        assert.strictEqual(context.sendJson.firstCall.args[1], 'notFound');
    });

    it('FindWorkspaces returns the workspace list', async () => {

        const http = sinon.stub().resolves({ data: [{ id: 'w1', name: 'One', memberships: [] }] });
        const context = createContext({ http, input: { outputType: 'array' } });
        await FindWorkspaces.receive(context);
        assert.deepStrictEqual(context.sendJson.firstCall.args, [{ result: [{ id: 'w1', name: 'One', imageUrl: undefined }], count: 1 }, 'out']);
    });

    it('MakeApiCall adds the API key and refuses other hosts', async () => {

        const http = sinon.stub().resolves({ status: 200, headers: {}, data: { id: 'user1' } });
        const context = createContext({ http, input: { url: '/v1/user', method: 'GET', headers: '{"X-Api-Key":"x","Accept":"application/json"}' } });
        await MakeApiCall.receive(context);
        assert.strictEqual(http.firstCall.args[0].url, 'https://api.clockify.me/api/v1/user');
        assert.strictEqual(http.firstCall.args[0].headers['X-Api-Key'], 'secret-key');
        assert.deepStrictEqual(context.sendJson.firstCall.args[0], { statusCode: 200, headers: {}, body: { id: 'user1' } });

        const evil = createContext({ http, input: { url: 'https://attacker.example/x', method: 'GET' } });
        await assert.rejects(MakeApiCall.receive(evil), CancelError);
        assert.strictEqual(http.callCount, 1);
    });

    it('ListProjects returns options and hides errors in the inspector', async () => {

        const http = sinon.stub().callsFake(async options => {
            if (options.url.endsWith('/api/v1/user')) {
                return { data: USER };
            }
            return { data: [{ id: 'p1', name: 'Website' }] };
        });
        const context = createContext({ http, input: { workspaceId: 'ws1' }, properties: { isSource: true } });
        await ListProjects.receive(context);
        assert.deepStrictEqual(context.sendJson.firstCall.args, [{ items: [{ id: 'p1', name: 'Website' }] }, 'out']);
        assert.deepStrictEqual(ListProjects.toSelectArray({ items: [{ id: 'p1', name: 'Website' }] }), [{ label: 'Website', value: 'p1' }]);

        const failing = createContext({ http: sinon.stub().rejects(new Error('boom')), input: { workspaceId: 'ws1' }, properties: { isSource: true } });
        await ListProjects.receive(failing);
        assert.deepStrictEqual(failing.sendJson.firstCall.args, [{ items: [] }, 'out']);
    });
});
