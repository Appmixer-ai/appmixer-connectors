'use strict';

const assert = require('assert');
const path = require('path');
const sinon = require('sinon');

const ROOT = path.join(__dirname, '../..');
const lib = require(path.join(ROOT, 'lib.js'));
const load = (name) => require(path.join(ROOT, 'core', name, name + '.js'));

class CancelError extends Error {}

const BASE = 'https://api.postmarkapp.com';

const createContext = (overrides = {}) => {

    let state = overrides.state;
    const sent = [];
    const cache = new Map();
    const context = {
        auth: { serverToken: 'server-token', accountToken: 'account-token' },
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

// Answer each "METHOD /path" with a body; record the calls.
const route = (context, routes) => {

    context.httpRequest.callsFake(async (options) => {
        const key = `${options.method} ${options.url.replace(BASE, '')}`;
        const handler = routes[key];
        if (!handler) {
            throw new Error('unexpected request ' + key);
        }
        const body = typeof handler === 'function' ? handler(options) : handler;
        return { status: 200, headers: {}, data: body };
    });
};

const httpError = (status, data) => {

    const err = new Error('Request failed with status code ' + status);
    err.response = { status, data };
    return err;
};

describe('appmixer.postmark', function() {

    afterEach(() => sinon.restore());

    describe('lib.request', function() {

        it('sends the Server Token header and no Account Token', async function() {

            const context = createContext();
            context.httpRequest.resolves({ status: 200, data: { ID: 1 } });

            const body = await lib.request(context, { path: '/server' });

            assert.deepStrictEqual(body, { ID: 1 });
            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, BASE + '/server');
            assert.strictEqual(options.headers['X-Postmark-Server-Token'], 'server-token');
            assert.strictEqual(options.headers['X-Postmark-Account-Token'], undefined);
        });

        it('turns a 422 into a CancelError with Postmark\'s ErrorCode and Message', async function() {

            const context = createContext();
            context.httpRequest.rejects(httpError(422, { ErrorCode: 300, Message: 'Invalid email request' }));

            await assert.rejects(lib.request(context, { method: 'POST', path: '/email', data: {} }), (error) => {
                assert(error instanceof CancelError);
                assert.match(error.message, /422 \(ErrorCode 300\): Invalid email request/);
                return true;
            });
        });

        it('leaves 429 and 5xx errors alone so the engine retries them', async function() {

            for (const status of [429, 500]) {
                const context = createContext();
                context.httpRequest.rejects(httpError(status, {}));
                await assert.rejects(lib.request(context, { path: '/server' }), (error) => !(error instanceof CancelError));
            }
        });

        it('converts a date to Postmark\'s Eastern Time format', function() {

            const context = createContext();
            // 17:00 UTC in December is 12:00 in New York (EST, UTC-5).
            assert.strictEqual(lib.toPostmarkDate(context, '2026-12-05T17:00:00Z', 'From Date'), '2026-12-05T12:00:00');
            // and 16:00 UTC in July is 12:00 in New York (EDT, UTC-4).
            assert.strictEqual(lib.toPostmarkDate(context, '2026-07-01T16:00:00Z', 'From Date'), '2026-07-01T12:00:00');
            assert.throws(() => lib.toPostmarkDate(context, 'not a date', 'From Date'), CancelError);
        });
    });

    describe('MakeApiCall', function() {

        it('refuses a URL on another host and sends nothing', async function() {

            const context = createContext();
            context.messages.in.content = { url: 'https://evil.example/steal', method: 'GET' };

            await assert.rejects(load('MakeApiCall').receive(context), CancelError);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });

        it('sends both tokens, the Designer key-value headers and parameters', async function() {

            const context = createContext();
            context.httpRequest.resolves({ status: 200, headers: { a: 'b' }, data: { TotalCount: 0 } });
            context.messages.in.content = {
                url: '/bounces',
                method: 'GET',
                parameters: JSON.stringify({ count: '10', offset: '0' }),
                headers: JSON.stringify({ 'X-Custom': 'yes' })
            };

            await load('MakeApiCall').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, BASE + '/bounces');
            assert.deepStrictEqual(options.params, { count: '10', offset: '0' });
            assert.strictEqual(options.headers['X-Custom'], 'yes');
            assert.strictEqual(options.headers['X-Postmark-Server-Token'], 'server-token');
            assert.strictEqual(options.headers['X-Postmark-Account-Token'], 'account-token');
            assert.deepStrictEqual(context.sent[0], { data: { statusCode: 200, headers: { a: 'b' }, body: { TotalCount: 0 } }, port: 'out' });
        });
    });

    describe('sending', function() {

        it('SendEmail maps the inputs to Postmark\'s fields and leaves unset tracking to the server', async function() {

            const context = createContext();
            let sentBody;
            route(context, { 'POST /email': (options) => {
                sentBody = options.data;
                return { To: 'a@example.com', MessageID: 'm-1', ErrorCode: 0, Message: 'OK' };
            } });
            context.messages.in.content = {
                from: 'sender@example.com',
                to: 'a@example.com',
                subject: 'Hi',
                textBody: 'Hello',
                tag: 'welcome',
                trackOpens: false,
                metadata: JSON.stringify({ orderId: '42' }),
                headers: JSON.stringify({ 'X-Campaign': 'spring' })
            };

            await load('SendEmail').receive(context);

            assert.deepStrictEqual(sentBody, {
                From: 'sender@example.com',
                To: 'a@example.com',
                Tag: 'welcome',
                Metadata: { orderId: '42' },
                Headers: [{ Name: 'X-Campaign', Value: 'spring' }],
                Subject: 'Hi',
                TextBody: 'Hello'
            });
            assert.strictEqual(context.sent[0].data.MessageID, 'm-1');
        });

        it('SendEmail needs a body before it calls Postmark', async function() {

            const context = createContext();
            context.messages.in.content = { from: 'sender@example.com', to: 'a@example.com', subject: 'Hi' };

            await assert.rejects(load('SendEmail').receive(context), CancelError);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });

        it('SendEmailWithTemplate addresses a template by ID or by alias', async function() {

            const bodies = [];
            for (const template of ['1234', 'welcome-v1']) {
                const context = createContext();
                route(context, { 'POST /email/withTemplate': (options) => {
                    bodies.push(options.data);
                    return { MessageID: 'm-1', ErrorCode: 0 };
                } });
                context.messages.in.content = {
                    template,
                    templateModel: '{"name": "Jane"}',
                    from: 'sender@example.com',
                    to: 'a@example.com',
                    inlineCss: true
                };
                await load('SendEmailWithTemplate').receive(context);
            }

            assert.strictEqual(bodies[0].TemplateId, 1234);
            assert.strictEqual(bodies[0].TemplateAlias, undefined);
            assert.strictEqual(bodies[1].TemplateAlias, 'welcome-v1');
            assert.deepStrictEqual(bodies[1].TemplateModel, { name: 'Jane' });
            assert.strictEqual(bodies[1].InlineCss, true);
        });

        it('SendBatchEmails reports the rejected messages without failing the batch', async function() {

            const context = createContext();
            route(context, { 'POST /email/batch': [
                { ErrorCode: 0, Message: 'OK', MessageID: 'm-1', To: 'a@example.com' },
                { ErrorCode: 406, Message: 'Inactive recipient' }
            ] });
            context.messages.in.content = { messages: JSON.stringify([{ From: 'x@example.com' }, { From: 'x@example.com' }]) };

            await load('SendBatchEmails').receive(context);

            const out = context.sent[0].data;
            assert.strictEqual(out.count, 2);
            assert.strictEqual(out.sentCount, 1);
            assert.strictEqual(out.failedCount, 1);
        });

        it('SendBatchEmails refuses more than 500 messages', async function() {

            const context = createContext();
            context.messages.in.content = { messages: JSON.stringify(new Array(501).fill({ From: 'x@example.com' })) };

            await assert.rejects(load('SendBatchEmails').receive(context), CancelError);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });
    });

    describe('templates', function() {

        it('UpdateTemplate keeps the current values of the fields left empty', async function() {

            const context = createContext();
            let putBody;
            route(context, {
                'GET /templates/welcome': {
                    TemplateId: 1, Name: 'Old', Subject: 'Hi {{name}}', HtmlBody: '<p>Hi</p>', TextBody: 'Hi', TemplateType: 'Standard'
                },
                'PUT /templates/welcome': (options) => {
                    putBody = options.data;
                    return { TemplateId: 1 };
                }
            });
            context.messages.in.content = { template: 'welcome', name: 'New' };

            await load('UpdateTemplate').receive(context);

            assert.deepStrictEqual(putBody, { Name: 'New', Subject: 'Hi {{name}}', HtmlBody: '<p>Hi</p>', TextBody: 'Hi' });
            assert.deepStrictEqual(context.sent[0], { data: {}, port: 'out' });
        });

        it('UpdateTemplate sends no Subject for a Layout template', async function() {

            const context = createContext();
            let putBody;
            route(context, {
                'GET /templates/5': { TemplateId: 5, Name: 'Layout', HtmlBody: '{{{@content}}}', TemplateType: 'Layout' },
                'PUT /templates/5': (options) => {
                    putBody = options.data;
                    return {};
                }
            });
            context.messages.in.content = { template: '5', htmlBody: '<div>{{{@content}}}</div>' };

            await load('UpdateTemplate').receive(context);

            assert.deepStrictEqual(putBody, { Name: 'Layout', HtmlBody: '<div>{{{@content}}}</div>' });
        });

        it('DeleteTemplate emits an empty object', async function() {

            const context = createContext();
            route(context, { 'DELETE /templates/welcome': { ErrorCode: 0, Message: 'Template 1 removed.' } });
            context.messages.in.content = { template: 'welcome' };

            await load('DeleteTemplate').receive(context);

            assert.deepStrictEqual(context.sent[0], { data: {}, port: 'out' });
        });
    });

    describe('Find components', function() {

        it('FindOutboundMessages sends one page of 500 with the filters, dates in Eastern Time', async function() {

            const context = createContext();
            let params;
            route(context, { 'GET /messages/outbound': (options) => {
                params = options.params;
                return { TotalCount: 1, Messages: [{ MessageID: 'm-1' }] };
            } });
            context.messages.in.content = {
                recipient: 'a@example.com',
                fromDate: '2026-12-05T17:00:00Z',
                metadataKey: 'orderId',
                metadataValue: '42',
                outputType: 'array'
            };

            await load('FindOutboundMessages').receive(context);

            assert.deepStrictEqual(params, {
                count: 500, offset: 0, recipient: 'a@example.com', fromdate: '2026-12-05T12:00:00', metadata_orderId: '42'
            });
            assert.deepStrictEqual(context.sent[0], { data: { result: [{ MessageID: 'm-1' }], count: 1 }, port: 'out' });
        });

        it('FindBounces fires notFound when nothing matches', async function() {

            const context = createContext();
            route(context, { 'GET /bounces': { TotalCount: 0, Bounces: [] } });
            context.messages.in.content = { emailFilter: 'nobody', outputType: 'first' };

            await load('FindBounces').receive(context);

            assert.deepStrictEqual(context.sent[0], { data: {}, port: 'notFound' });
        });

        it('FindTemplates offers its item fields as output options', async function() {

            const context = createContext({ properties: { generateOutputPortOptions: true } });
            context.messages.in.content = { outputType: 'first' };

            await load('FindTemplates').receive(context);

            const values = context.sent[0].data.map(option => option.value);
            assert(values.includes('TemplateId'));
            assert.strictEqual(context.httpRequest.callCount, 0);
        });

        it('a private source returns no options instead of failing in the inspector', async function() {

            const context = createContext({ properties: { isSource: true } });
            context.httpRequest.rejects(httpError(401, { ErrorCode: 10, Message: 'Bad token' }));

            await load('ListMessageStreams').receive(context);

            assert.deepStrictEqual(context.sent[0], { data: { items: [] }, port: 'out' });
        });

        it('ListMessageStreams leaves out inbound streams', async function() {

            const context = createContext();
            route(context, { 'GET /message-streams': { MessageStreams: [
                { ID: 'outbound', Name: 'Transactional', MessageStreamType: 'Transactional' },
                { ID: 'inbound', Name: 'Inbound', MessageStreamType: 'Inbound' }
            ] } });

            await load('ListMessageStreams').receive(context);

            assert.deepStrictEqual(load('ListMessageStreams').toSelectArray(context.sent[0].data), [
                { label: 'Transactional (outbound)', value: 'outbound' }
            ]);
        });
    });

    describe('bounces and suppressions', function() {

        it('ActivateBounce emits the reactivated bounce', async function() {

            const context = createContext();
            route(context, { 'PUT /bounces/692560173/activate': { Message: 'OK', Bounce: { ID: 692560173, Inactive: false } } });
            context.messages.in.content = { bounceId: '692560173' };

            await load('ActivateBounce').receive(context);

            assert.deepStrictEqual(context.sent[0].data, { ID: 692560173, Inactive: false });
        });

        it('CreateSuppression fails when Postmark answers Status Failed', async function() {

            const context = createContext();
            route(context, { 'POST /message-streams/outbound/suppressions': { Suppressions: [
                { EmailAddress: 'bad', Status: 'Failed', Message: 'An invalid email address was provided.' }
            ] } });
            context.messages.in.content = { messageStream: 'outbound', emailAddress: 'bad' };

            await assert.rejects(load('CreateSuppression').receive(context), /invalid email address/);
        });
    });

    describe('webhook triggers', function() {

        const webhookContext = (state, { query, data, headers } = {}) => {
            const context = createContext({ state });
            context.messages = {
                webhook: { content: { query: query || {}, data: data || {}, headers: headers || {} } }
            };
            return context;
        };

        it('registers a webhook with only its event type on and a token in the URL', async function() {

            const context = createContext({ properties: { messageStream: 'outbound', includeContent: true } });
            let body;
            let stateDuringCreate;
            route(context, { 'POST /webhooks': (options) => {
                body = options.data;
                stateDuringCreate = context.getState();
                return { ID: 1234567 };
            } });

            await load('EmailBounced').start(context);

            assert.strictEqual(body.MessageStream, 'outbound');
            assert.deepStrictEqual(body.Triggers.Bounce, { IncludeContent: true, Enabled: true });
            for (const name of ['Open', 'Click', 'Delivery', 'SpamComplaint', 'SubscriptionChange']) {
                assert.deepStrictEqual(body.Triggers[name], { Enabled: false });
            }
            const token = new URL(body.Url).searchParams.get('token');
            assert(token && token.length >= 32);
            // Postmark verifies the URL while the webhook is created: the token must already be known.
            assert.deepStrictEqual(stateDuringCreate, { token, verifying: true });
            assert.deepStrictEqual(context.getState(), { webhookId: 1234567, token });
        });

        it('rejects a call without the right token with 403 and emits nothing', async function() {

            for (const query of [{}, { token: 'wrong' }]) {
                const context = webhookContext({ webhookId: 1, token: 'secret' }, { query, data: { RecordType: 'Bounce' } });
                await load('EmailBounced').receive(context);
                assert.deepStrictEqual(context.response.firstCall.args, [{ error: 'Forbidden' }, 403]);
                assert.strictEqual(context.sendJson.callCount, 0);
            }
        });

        it('answers Postmark\'s verification calls with 200 and emits nothing', async function() {

            const context = webhookContext({ token: 'secret', verifying: true }, {
                query: { token: 'secret' }, data: { RecordType: 'Delivery', MessageID: 'test' }
            });

            await load('EmailDelivered').receive(context);

            assert.strictEqual(context.response.callCount, 1);
            assert.deepStrictEqual(context.response.firstCall.args, []);
            assert.strictEqual(context.sendJson.callCount, 0);
        });

        it('emits an event once and ignores a redelivery with the same trace ID', async function() {

            const cache = new Map();
            const staticCache = { get: async (k) => cache.get(k), set: async (k, v) => cache.set(k, v) };
            const event = { RecordType: 'Delivery', MessageID: 'm-1', Recipient: 'a@example.com' };
            const emitted = [];
            for (let i = 0; i < 2; i++) {
                const context = webhookContext({ webhookId: 1, token: 'secret' }, {
                    query: { token: 'secret' }, data: event, headers: { 'X-PM-Webhook-Trace-Id': 'trace-1' }
                });
                context.staticCache = staticCache;
                await load('EmailDelivered').receive(context);
                emitted.push(...context.sent);
                assert.strictEqual(context.response.callCount, 1);
            }

            assert.deepStrictEqual(emitted, [{ data: event, port: 'out' }]);
        });

        it('drops an event of another record type', async function() {

            const context = webhookContext({ webhookId: 1, token: 'secret' }, {
                query: { token: 'secret' }, data: { RecordType: 'Open', MessageID: 'm-1' }
            });

            await load('LinkClicked').receive(context);

            assert.strictEqual(context.sendJson.callCount, 0);
            assert.strictEqual(context.response.callCount, 1);
        });

        it('deletes the webhook on stop and tolerates one that is already gone', async function() {

            const context = createContext({ state: { webhookId: 99, token: 'secret' } });
            context.httpRequest.rejects(httpError(404, { ErrorCode: 1300, Message: 'not found' }));

            await load('EmailOpened').stop(context);

            assert.strictEqual(context.httpRequest.firstCall.args[0].method, 'DELETE');
            assert.strictEqual(context.httpRequest.firstCall.args[0].url, BASE + '/webhooks/99');
        });

        it('test() of Email Bounced skips spam complaints and writes no state', async function() {

            const context = createContext({ properties: { messageStream: 'outbound' } });
            const saveState = sinon.spy(context, 'saveState');
            route(context, { 'GET /bounces': { Bounces: [
                { ID: 1, Type: 'SpamComplaint', RecordType: 'Bounce' },
                { ID: 2, Type: 'HardBounce', RecordType: 'Bounce', Email: 'a@example.com' }
            ] } });

            await load('EmailBounced').test(context);

            assert.strictEqual(context.sent[0].data.ID, 2);
            assert.strictEqual(context.sent[0].data.RecordType, 'Bounce');
            assert.strictEqual(saveState.callCount, 0);
        });

        it('test() of Email Delivered shapes the delivery event of a sent message', async function() {

            const context = createContext({ properties: {} });
            route(context, {
                'GET /messages/outbound': { Messages: [{ MessageID: 'm-1' }] },
                'GET /messages/outbound/m-1/details': {
                    MessageID: 'm-1', Tag: 'welcome', MessageStream: 'outbound', Metadata: { a: '1' },
                    MessageEvents: [{ Type: 'Delivered', Recipient: 'a@example.com', ReceivedAt: '2026-12-05T10:00:00Z', Details: { DeliveryMessage: '250 OK' } }]
                }
            });

            await load('EmailDelivered').test(context);

            assert.deepStrictEqual(context.sent[0].data, {
                RecordType: 'Delivery', MessageID: 'm-1', Recipient: 'a@example.com', DeliveredAt: '2026-12-05T10:00:00Z',
                Details: '250 OK', Tag: 'welcome', MessageStream: 'outbound', Metadata: { a: '1' }
            });
        });

        it('test() throws when there is no event to show', async function() {

            const context = createContext({ properties: {} });
            route(context, { 'GET /messages/outbound/clicks': { Clicks: [] } });

            await assert.rejects(load('LinkClicked').test(context), CancelError);
        });
    });
});
