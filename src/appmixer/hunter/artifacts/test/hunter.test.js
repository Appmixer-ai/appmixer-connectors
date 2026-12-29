'use strict';

const assert = require('assert');
const path = require('path');
const sinon = require('sinon');

const ROOT = path.join(__dirname, '../..');
const lib = require(path.join(ROOT, 'lib.js'));
const load = (name) => require(path.join(ROOT, 'core', name, name + '.js'));

class CancelError extends Error {}

const API = 'https://api.hunter.io/v2';

const createContext = (overrides = {}) => {

    let state = overrides.state;
    const sent = [];
    const cache = new Map();
    const context = {
        auth: { apiKey: 'test-key' },
        config: {},
        properties: {},
        state: {},
        componentId: 'component-1',
        messages: { in: { content: {} } },
        CancelError,
        httpRequest: sinon.stub(),
        sendJson: sinon.stub().callsFake(async (data, port) => sent.push({ data, port })),
        setTimeout: sinon.stub().resolves('timeout-1'),
        response: sinon.stub().resolves(),
        getWebhookUrl: () => 'https://api.appmixer.example/flows/1/components/2',
        loadState: async () => state,
        saveState: sinon.stub().callsFake(async (value) => {
            state = value;
        }),
        lock: async () => ({ unlock: async () => {} }),
        staticCache: {
            get: async (key) => cache.get(key),
            set: async (key, value) => cache.set(key, value)
        },
        log: async () => {},
        ...overrides
    };
    context.sent = sent;
    context.getState = () => state;
    return context;
};

const httpError = (status, errors) => {

    const err = new Error('Request failed with status code ' + status);
    err.response = { status, data: { errors } };
    return err;
};

const lead = (id, createdAt) => ({ id, email: 'lead' + id + '@example.com', created_at: createdAt });

describe('appmixer.hunter', function() {

    afterEach(() => sinon.restore());

    describe('lib.request', function() {

        it('sends the API key in the X-API-KEY header, never in the URL', async function() {

            const context = createContext();
            context.httpRequest.resolves({ status: 200, data: { data: { id: 1 } } });

            await lib.request(context, { path: '/leads/1' });

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, API + '/leads/1');
            assert.strictEqual(options.headers['X-API-KEY'], 'test-key');
            assert(!options.url.includes('test-key'));
        });

        it('serializes arrays as repeated key[] parameters and drops empty values', function() {

            const query = lib.toQueryString({ a: 'x', b: ['valid', 'unknown'], c: '', d: undefined, e: 0 });
            assert.strictEqual(query, 'a=x&b%5B%5D=valid&b%5B%5D=unknown&e=0');
        });

        it('turns a Hunter client error into a CancelError with Hunter\'s details', async function() {

            const context = createContext();
            context.httpRequest.rejects(httpError(400, [{ id: 'wrong_params', code: 400, details: 'You are missing the domain parameter' }]));

            await assert.rejects(lib.request(context, { path: '/domain-search' }), (err) => {
                assert(err instanceof CancelError);
                assert.match(err.message, /400: wrong_params: You are missing the domain parameter/);
                assert.strictEqual(err.status, 400);
                return true;
            });
        });

        it('leaves 403 (Hunter\'s rate limit) and 5xx alone so the engine retries them', async function() {

            const context = createContext();
            const rateLimited = httpError(403, [{ id: 'too_many_requests' }]);
            context.httpRequest.rejects(rateLimited);

            await assert.rejects(lib.request(context, { path: '/leads' }), (err) => err === rateLimited);
        });
    });

    describe('MakeApiCall', function() {

        it('refuses a URL on another host and sends nothing', async function() {

            const context = createContext({
                messages: { in: { content: { url: 'https://evil.example/v2/leads', method: 'GET' } } }
            });

            await assert.rejects(load('MakeApiCall').receive(context), CancelError);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });

        it('refuses a protocol-relative URL', async function() {

            const context = createContext({
                messages: { in: { content: { url: '//evil.example/leads', method: 'GET' } } }
            });

            await assert.rejects(load('MakeApiCall').receive(context), CancelError);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });

        it('resolves a relative path under /v2 and applies the Designer key-value strings', async function() {

            const context = createContext({
                messages: { in: { content: {
                    url: '/leads',
                    method: 'GET',
                    parameters: '{"limit":"1"}',
                    headers: '{"Accept":"application/json","X-API-KEY":"other"}'
                } } }
            });
            context.httpRequest.resolves({ status: 200, headers: {}, data: { data: { leads: [] } } });

            await load('MakeApiCall').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, API + '/leads');
            assert.deepStrictEqual(options.params, { limit: '1' });
            assert.strictEqual(options.headers.Accept, 'application/json');
            assert.strictEqual(options.headers['X-API-KEY'], 'test-key');
            assert.strictEqual(context.sent[0].data.statusCode, 200);
        });

        it('keeps a path that already starts with /v2', function() {

            const context = createContext();
            assert.strictEqual(lib.resolveApiUrl(context, '/v2/account'), API + '/account');
            assert.strictEqual(lib.resolveApiUrl(context, 'https://api.hunter.io/v2/account'), API + '/account');
        });
    });

    describe('EmailFinder', function() {

        it('sends to notFound when Hunter finds no email', async function() {

            const context = createContext({
                messages: { in: { content: { domain: 'stripe.com', firstName: 'Nobody', lastName: 'Here' } } }
            });
            context.httpRequest.resolves({ status: 200, data: { data: { email: null, score: null } } });

            await load('EmailFinder').receive(context);

            assert.strictEqual(context.sent[0].port, 'notFound');
            assert.strictEqual(context.sent[0].data.domain, 'stripe.com');
        });

        it('requires a name unless a LinkedIn handle is given', async function() {

            const context = createContext({ messages: { in: { content: { domain: 'stripe.com', firstName: 'Patrick' } } } });
            await assert.rejects(load('EmailFinder').receive(context), CancelError);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });
    });

    describe('VerifyEmail', function() {

        it('checks again a minute later when Hunter is still verifying', async function() {

            sinon.stub(lib, 'sleep').resolves();
            const context = createContext({ messages: { in: { content: { email: 'slow@example.com' } } } });
            context.httpRequest.resolves({ status: 202, data: { data: {}, meta: { message: 'in progress' } } });

            await load('VerifyEmail').receive(context);

            assert.strictEqual(context.httpRequest.callCount, 3);
            assert.strictEqual(context.sent.length, 0);
            const [payload, delay] = context.setTimeout.firstCall.args;
            assert.strictEqual(payload.email, 'slow@example.com');
            assert(delay >= 60000);
        });

        it('emits the result of a continuation', async function() {

            const context = createContext({
                messages: { timeout: { content: { email: 'slow@example.com', deadline: Date.now() + 60000 } } }
            });
            context.httpRequest.resolves({ status: 200, data: { data: { email: 'slow@example.com', status: 'valid' } } });

            await load('VerifyEmail').receive(context);

            assert.deepStrictEqual(context.sent[0], { port: 'out', data: { email: 'slow@example.com', status: 'valid' } });
        });
    });

    describe('AddRecipientsToSequence', function() {

        it('sends typed lists as JSON arrays and returns an empty skip list for null', async function() {

            const context = createContext({
                messages: { in: { content: {
                    sequenceId: '42',
                    emails: 'a@example.com, b@example.com\nc@example.com',
                    leadIds: '1,2'
                } } }
            });
            const data = { recipients_added: 5, skipped_recipients: null };
            context.httpRequest.resolves({ status: 201, data: { data } });

            await load('AddRecipientsToSequence').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, API + '/campaigns/42/recipients');
            assert.deepStrictEqual(options.data, { emails: ['a@example.com', 'b@example.com', 'c@example.com'], lead_ids: [1, 2] });
            assert.deepStrictEqual(context.sent[0].data, { sequence_id: '42', recipients_added: 5, skipped_recipients: [] });
        });
    });

    describe('webhook triggers', function() {

        it('registers one webhook per event, each URL carrying the token and the event', async function() {

            const context = createContext({ properties: { events: ['message.read', 'message.clicked'] } });
            let id = 10;
            context.httpRequest.callsFake(async () => ({ status: 201, data: { data: { id: id++ } } }));

            await load('SequenceEmailOpenedOrClicked').start(context);

            assert.strictEqual(context.httpRequest.callCount, 2);
            const state = context.getState();
            assert.strictEqual(state.webhooks.length, 2);
            const first = context.httpRequest.firstCall.args[0].data;
            assert.strictEqual(first.event, 'message.read');
            const url = new URL(first.target_url);
            assert.strictEqual(url.searchParams.get('token'), state.token);
            assert.strictEqual(url.searchParams.get('event'), 'message.read');
        });

        it('deletes the webhooks it created when a later registration fails', async function() {

            const context = createContext({ properties: { events: ['message.read', 'message.clicked'] } });
            context.httpRequest.onFirstCall().resolves({ status: 201, data: { data: { id: 10 } } });
            context.httpRequest.onSecondCall().rejects(httpError(400, [{ id: 'invalid_event' }]));
            context.httpRequest.onThirdCall().resolves({ status: 204, data: '' });

            await assert.rejects(load('SequenceEmailOpenedOrClicked').start(context));

            const cleanup = context.httpRequest.thirdCall.args[0];
            assert.strictEqual(cleanup.method, 'DELETE');
            assert.strictEqual(cleanup.url, API + '/webhooks/10');
        });

        it('rejects a delivery without the token and emits nothing', async function() {

            const context = createContext({
                state: { token: 'secret-token', webhooks: [{ id: 1, event: 'message.replied' }] },
                messages: { webhook: { content: { query: { token: 'wrong', event: 'message.replied' }, data: { id: 1 } } } }
            });

            await load('SequenceEmailReplied').receive(context);

            assert.strictEqual(context.sent.length, 0);
            assert.deepStrictEqual(context.response.firstCall.args, [{ error: 'Forbidden' }, 403]);
        });

        it('emits a delivery once, with its event, and ignores other sequences', async function() {

            const message = { id: 4829, opens: 1, clicks: 0, replied: true, campaign: { id: 7 } };
            const delivery = (data) => ({ query: { token: 'secret-token', event: 'message.replied' }, data });
            const context = createContext({
                properties: { sequenceId: '7' },
                state: { token: 'secret-token' },
                messages: { webhook: { content: delivery(message) } }
            });
            const trigger = load('SequenceEmailReplied');

            await trigger.receive(context);
            await trigger.receive(context);
            context.messages.webhook.content = delivery({ ...message, id: 5000, campaign: { id: 8 } });
            await trigger.receive(context);

            assert.strictEqual(context.sent.length, 1);
            assert.strictEqual(context.sent[0].data.event, 'message.replied');
            assert.strictEqual(context.sent[0].data.id, 4829);
        });

        it('deletes the registered webhooks on stop', async function() {

            const context = createContext({ state: { token: 't', webhooks: [{ id: 3, event: 'message.replied' }] } });
            context.httpRequest.resolves({ status: 204, data: '' });

            await load('SequenceEmailReplied').stop(context);

            assert.strictEqual(context.httpRequest.firstCall.args[0].url, API + '/webhooks/3');
        });
    });

    describe('NewLead', function() {

        const answer = (context, leads, count) => {
            const meta = { count: count === undefined ? leads.length : count };
            context.httpRequest.resolves({ status: 200, data: { data: { leads }, meta } });
        };

        it('records the existing leads on the first poll without emitting them', async function() {

            const context = createContext();
            answer(context, [lead(2, '2026-12-02 10:00:00 UTC'), lead(1, '2026-12-01 10:00:00 UTC')]);

            await load('NewLead').tick(context);

            assert.strictEqual(context.sent.length, 0);
            assert.deepStrictEqual(context.getState().known, [2, 1]);
            const url = context.httpRequest.firstCall.args[0].url;
            assert.match(url, /sort=newest/);
        });

        it('emits leads saved after the last poll, oldest first', async function() {

            const context = createContext({ state: { known: [1] } });
            context.state = { known: [1] };
            answer(context, [lead(3, '2026-12-03 10:00:00 UTC'), lead(2, '2026-12-02 10:00:00 UTC'), lead(1, '2026-12-01 10:00:00 UTC')]);

            await load('NewLead').tick(context);

            assert.deepStrictEqual(context.sent.map(item => item.data.id), [2, 3]);
        });

        it('does not fire an older lead pulled onto a truncated page', async function() {

            const context = createContext();
            context.state = { known: [3, 2], floor: '2026-12-02 10:00:00 UTC' };
            // Lead 3 was deleted; lead 1 (older than the floor) moved onto the page.
            answer(context, [lead(2, '2026-12-02 10:00:00 UTC'), lead(1, '2026-12-01 10:00:00 UTC')], 500);

            await load('NewLead').tick(context);

            assert.strictEqual(context.sent.length, 0);
        });

        it('keeps the state when Hunter answers with no leads', async function() {

            const context = createContext();
            context.state = { known: [2, 1] };
            answer(context, []);

            await load('NewLead').tick(context);

            assert.strictEqual(context.saveState.callCount, 0);
            assert.strictEqual(context.sent.length, 0);
        });
    });
});
