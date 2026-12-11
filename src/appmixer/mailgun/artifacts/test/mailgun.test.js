'use strict';

const assert = require('assert');
const crypto = require('crypto');

const lib = require('../../lib');
const auth = require('../../auth');
const SendEmail = require('../../core/SendEmail/SendEmail');
const SendTemplateEmail = require('../../core/SendTemplateEmail/SendTemplateEmail');
const FindEvents = require('../../core/FindEvents/FindEvents');
const FindDomains = require('../../core/FindDomains/FindDomains');
const ListTemplates = require('../../core/ListTemplates/ListTemplates');
const ListDomains = require('../../core/ListDomains/ListDomains');
const AddListMember = require('../../core/AddListMember/AddListMember');
const UpdateListMember = require('../../core/UpdateListMember/UpdateListMember');
const GetListMember = require('../../core/GetListMember/GetListMember');
const AddUnsubscribe = require('../../core/AddUnsubscribe/AddUnsubscribe');
const GetBounce = require('../../core/GetBounce/GetBounce');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const EmailDelivered = require('../../core/EmailDelivered/EmailDelivered');
const EmailFailed = require('../../core/EmailFailed/EmailFailed');

class CancelError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CancelError';
    }
}

const httpError = (status, data) => {
    const err = new Error('Request failed with status code ' + status);
    err.response = { status, headers: {}, data };
    return err;
};

// Responses are consumed in order; an Error makes httpRequest reject with it.
const createContext = ({ content = {}, properties = {}, state, responses = [], webhook, region = 'us' } = {}) => {

    const cache = {};
    return {
        auth: { apiKey: 'key-0123456789abcdef', region },
        config: {},
        properties,
        state,
        componentId: 'component-1',
        flowDescriptor: { 'component-1': { label: 'Find' } },
        messages: webhook ? { webhook: { content: webhook } } : { in: { content } },
        CancelError,
        requests: [],
        sent: [],
        responded: [],
        logs: [],
        savedState: undefined,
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
        async response(body, status) {
            this.responded.push({ body, status: status || 200 });
        },
        async log(entry) {
            this.logs.push(entry);
        },
        async saveState(value) {
            this.savedState = value;
        },
        async loadState() {
            return this.state;
        },
        getWebhookUrl() {
            return 'https://api.appmixer.example/flows/1/components/component-1';
        },
        async lock() {
            return { unlock() {} };
        },
        staticCache: {
            async get(key) {
                return cache[key];
            },
            async set(key, value) {
                cache[key] = value;
            }
        }
    };
};

// The fields of a multipart body built by lib.buildMultipart, as [name, value] pairs.
const multipartFields = (request) => {
    const body = Buffer.isBuffer(request.data) ? request.data.toString('utf8') : String(request.data);
    const pairs = [];
    const re = /Content-Disposition: form-data; name="([^"]+)"\r\n\r\n([\s\S]*?)\r\n--/g;
    let match;
    while ((match = re.exec(body))) {
        pairs.push([match[1], match[2]]);
    }
    return pairs;
};

const sign = (key, timestamp, token) => crypto.createHmac('sha256', key).update(timestamp + token).digest('hex');

const webhookCall = (key, eventData, { token = 'token-' + Math.random(), timestamp = String(Math.floor(Date.now() / 1000)) } = {}) => ({
    headers: { 'content-type': 'application/json' },
    data: {
        signature: { timestamp, token, signature: sign(key, timestamp, token) },
        'event-data': eventData
    }
});

const DELIVERED = {
    id: 'CPgfbmQMTCKtHW6uIWtuVe',
    event: 'delivered',
    timestamp: 1765497600.5,
    'log-level': 'info',
    recipient: 'alice@example.com',
    'recipient-domain': 'example.com',
    tags: ['orders'],
    'user-variables': { orderId: '1001' },
    'delivery-status': { code: 250, message: 'OK', 'attempt-no': 1, 'mx-host': 'mx.example.com' },
    message: { headers: { 'message-id': 'abc@mg.example.com', subject: 'Hello', from: 'a@mg.example.com', to: 'alice@example.com' } }
};

describe('mailgun', () => {

    describe('region and host', () => {

        it('maps the regions to their hosts and defaults an empty region to US', () => {
            assert.strictEqual(lib.apiOrigin('us'), 'https://api.mailgun.net');
            assert.strictEqual(lib.apiOrigin('eu'), 'https://api.eu.mailgun.net');
            assert.strictEqual(lib.apiOrigin(undefined), 'https://api.mailgun.net');
        });

        it('makes no request at all with a region that is not on the list', async () => {
            const context = createContext({ region: 'evil.example/x?' });
            await assert.rejects(() => lib.request(context, { path: '/v4/domains' }), /Invalid Mailgun region/);
            await assert.rejects(() => auth.definition.validate({
                apiKey: 'key-1', region: 'EU',
                httpRequest: context.httpRequest.bind(context)
            }), /Invalid Mailgun region/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('sends Basic auth with the user "api" to the EU host', async () => {
            const context = createContext({ region: 'eu', responses: [{ data: { items: [] } }] });
            await auth.definition.validate({ apiKey: 'key-1', region: 'eu', httpRequest: context.httpRequest.bind(context) });
            assert.strictEqual(context.requests[0].url, 'https://api.eu.mailgun.net/v4/domains?limit=1');
            assert.strictEqual(context.requests[0].headers.Authorization, 'Basic ' + Buffer.from('api:key-1').toString('base64'));
        });
    });

    describe('errors', () => {

        it('turns a 400 into a CancelError with the Mailgun message', async () => {
            const context = createContext({ responses: [httpError(400, { message: 'to parameter is not a valid address' })] });
            await assert.rejects(() => lib.request(context, { path: '/x' }), err => err instanceof CancelError && /not a valid address/.test(err.message));
        });

        it('keeps 420 and 429 retryable', async () => {
            for (const status of [420, 429]) {
                const context = createContext({ responses: [httpError(status, { message: 'limit' })] });
                await assert.rejects(() => lib.request(context, { path: '/x' }), err => !(err instanceof CancelError) && err.status === status);
            }
        });
    });

    describe('SendEmail', () => {

        it('posts the message as multipart form data', async () => {
            const context = createContext({
                content: {
                    domain: 'mg.example.com', from: 'Acme <a@mg.example.com>', to: 'alice@example.com, bob@example.com',
                    subject: 'Hi', text: 'Hello', tag: 'orders', testMode: true, tracking: 'no',
                    customVariables: '{"orderId": "1001"}', deliveryTime: '2026-12-14T12:00:00Z'
                },
                responses: [{ data: { id: '<1@mg.example.com>', message: 'Queued. Thank you.' } }]
            });
            await SendEmail.receive(context);
            const request = context.requests[0];
            assert.strictEqual(request.method, 'POST');
            assert.strictEqual(request.url, 'https://api.mailgun.net/v3/mg.example.com/messages');
            assert.match(request.headers['Content-Type'], /^multipart\/form-data; boundary=/);
            const fields = Object.fromEntries(multipartFields(request));
            assert.strictEqual(fields.to, 'alice@example.com, bob@example.com');
            assert.strictEqual(fields['o:testmode'], 'yes');
            assert.strictEqual(fields['o:tag'], 'orders');
            assert.strictEqual(fields['o:tracking'], 'no');
            assert.strictEqual(fields['v:orderId'], '1001');
            assert.strictEqual(fields['o:deliverytime'], 'Mon, 14 Dec 2026 12:00:00 GMT');
            assert.strictEqual(fields.html, undefined);
            assert.deepStrictEqual(context.sent, [{ data: { id: '<1@mg.example.com>', message: 'Queued. Thank you.' }, port: 'out' }]);
        });

        it('needs a text or an HTML body', async () => {
            const context = createContext({ content: { domain: 'mg.example.com', from: 'a@mg.example.com', to: 'b@example.com', subject: 'Hi' } });
            await assert.rejects(() => SendEmail.receive(context), /Text or HTML is required/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('encodes the domain in the path', async () => {
            const context = createContext({ content: { domain: '../v1/keys', from: 'a', to: 'b', subject: 's', text: 't' } });
            await SendEmail.receive(context);
            assert.strictEqual(context.requests[0].url, 'https://api.mailgun.net/v3/..%2Fv1%2Fkeys/messages');
        });
    });

    describe('SendTemplateEmail', () => {

        it('sends the template, its version and the variables as JSON', async () => {
            const context = createContext({
                content: {
                    domain: 'mg.example.com', to: 'alice@example.com', template: 'order-shipped', templateVersion: 'v2',
                    templateVariables: { name: 'Alice' }, generateText: true
                },
                responses: [{ data: { id: '<2@mg.example.com>', message: 'Queued. Thank you.' } }]
            });
            await SendTemplateEmail.receive(context);
            const fields = Object.fromEntries(multipartFields(context.requests[0]));
            assert.strictEqual(fields.template, 'order-shipped');
            assert.strictEqual(fields['t:version'], 'v2');
            assert.strictEqual(fields['t:variables'], '{"name":"Alice"}');
            assert.strictEqual(fields['t:text'], 'yes');
            assert.strictEqual(fields.from, undefined);
        });

        it('rejects template variables that are not a JSON object', async () => {
            const context = createContext({ content: { domain: 'mg.example.com', to: 'a@example.com', template: 't', templateVariables: '[1]' } });
            await assert.rejects(() => SendTemplateEmail.receive(context), /must be a JSON object/);
        });
    });

    describe('FindEvents', () => {

        it('asks for one page newest first and strips the angle brackets of a message ID', async () => {
            const context = createContext({
                content: { domain: 'mg.example.com', event: 'delivered', messageId: '<abc@mg.example.com>', outputType: 'first' },
                responses: [{ data: { items: [DELIVERED] } }]
            });
            await FindEvents.receive(context);
            const url = new URL(context.requests[0].url);
            assert.strictEqual(url.pathname, '/v3/mg.example.com/events');
            assert.strictEqual(url.searchParams.get('message-id'), 'abc@mg.example.com');
            assert.strictEqual(url.searchParams.get('ascending'), 'no');
            assert.strictEqual(url.searchParams.get('limit'), '300');
            const { data, port } = context.sent[0];
            assert.strictEqual(port, 'out');
            assert.strictEqual(data.id, 'CPgfbmQMTCKtHW6uIWtuVe');
            assert.strictEqual(data.messageId, 'abc@mg.example.com');
            assert.strictEqual(data.date, '2025-12-12T00:00:00.500Z');
            assert.deepStrictEqual(data.deliveryStatus, { code: 250, message: 'OK', attemptNo: 1, mxHost: 'mx.example.com' });
        });

        it('reads a time range backwards from its end', async () => {
            const context = createContext({
                content: { domain: 'mg.example.com', fromDate: '2026-12-01T00:00:00Z', toDate: '2026-12-02T00:00:00Z' },
                responses: [{ data: { items: [] } }]
            });
            await FindEvents.receive(context);
            const url = new URL(context.requests[0].url);
            assert.strictEqual(url.searchParams.get('begin'), String(Date.parse('2026-12-02T00:00:00Z') / 1000));
            assert.strictEqual(url.searchParams.get('end'), String(Date.parse('2026-12-01T00:00:00Z') / 1000));
            assert.deepStrictEqual(context.sent, [{ data: {}, port: 'notFound' }]);
        });
    });

    describe('FindDomains', () => {

        it('makes one request of 1000 domains', async () => {
            const context = createContext({
                content: { state: 'active', outputType: 'array' },
                responses: [{ data: { total_count: 1, items: [{ id: '1', name: 'mg.example.com', state: 'active' }] } }]
            });
            await FindDomains.receive(context);
            assert.strictEqual(context.requests.length, 1);
            assert.strictEqual(context.requests[0].url, 'https://api.mailgun.net/v4/domains?state=active&sort=name&limit=1000');
            assert.strictEqual(context.sent[0].data.count, 1);
        });
    });

    describe('dropdown sources', () => {

        it('ListTemplates offers nothing until a domain is chosen', async () => {
            const context = createContext({ content: {}, properties: { isSource: true } });
            await ListTemplates.receive(context);
            assert.strictEqual(context.requests.length, 0);
            assert.deepStrictEqual(context.sent[0].data, { result: [], count: 0 });
        });

        it('ListDomains returns an empty list in the inspector when the request fails', async () => {
            const context = createContext({ properties: { isSource: true }, responses: [httpError(401, 'Forbidden')] });
            await ListDomains.receive(context);
            assert.deepStrictEqual(context.sent[0].data, { result: [], count: 0 });
            assert.deepStrictEqual(ListDomains.toSelectArray({ result: [{ name: 'a.com', state: 'active' }, { name: 'b.com', state: 'unverified' }] }),
                [{ label: 'a.com', value: 'a.com' }, { label: 'b.com (unverified)', value: 'b.com' }]);
        });
    });

    describe('mailing list members', () => {

        it('AddListMember sends subscribed and upsert as yes/no and the variables as JSON', async () => {
            const context = createContext({
                content: { listAddress: 'news@mg.example.com', address: 'alice@example.com', vars: '{"plan":"pro"}', subscribed: false, upsert: true },
                responses: [{ data: { member: { address: 'alice@example.com', subscribed: false } } }]
            });
            await AddListMember.receive(context);
            assert.strictEqual(context.requests[0].url, 'https://api.mailgun.net/v3/lists/news%40mg.example.com/members');
            const fields = Object.fromEntries(multipartFields(context.requests[0]));
            assert.deepStrictEqual(fields, { address: 'alice@example.com', vars: '{"plan":"pro"}', subscribed: 'no', upsert: 'yes' });
            assert.deepStrictEqual(context.sent[0].data, { address: 'alice@example.com', subscribed: false });
        });

        it('UpdateListMember leaves out the fields that stay unchanged', async () => {
            const context = createContext({ content: { listAddress: 'news@mg.example.com', memberAddress: 'alice@example.com', name: 'Alice B', subscribed: '' } });
            await UpdateListMember.receive(context);
            assert.strictEqual(context.requests[0].method, 'PUT');
            assert.deepStrictEqual(multipartFields(context.requests[0]), [['name', 'Alice B']]);
            assert.deepStrictEqual(context.sent[0], { data: {}, port: 'out' });
        });

        it('GetListMember unwraps the member', async () => {
            const context = createContext({
                content: { listAddress: 'news@mg.example.com', memberAddress: 'alice@example.com' },
                responses: [{ data: { member: { address: 'alice@example.com', name: 'Alice', subscribed: true, vars: {} } } }]
            });
            await GetListMember.receive(context);
            assert.strictEqual(context.sent[0].data.name, 'Alice');
        });
    });

    describe('suppressions', () => {

        it('AddUnsubscribe unsubscribes from everything by default', async () => {
            const context = createContext({
                content: { domain: 'mg.example.com', address: 'alice@example.com' },
                responses: [{ data: { message: '1 address has been added to the unsubscribes table' } }]
            });
            await AddUnsubscribe.receive(context);
            assert.deepStrictEqual(multipartFields(context.requests[0]), [['address', 'alice@example.com'], ['tag', '*']]);
            assert.strictEqual(context.sent[0].data.tag, '*');
        });

        it('GetBounce fails when the address has not bounced', async () => {
            const context = createContext({
                content: { domain: 'mg.example.com', address: 'alice@example.com' },
                responses: [httpError(404, { message: 'Address not found in bounces table' })]
            });
            await assert.rejects(() => GetBounce.receive(context),
                err => err instanceof CancelError && /not found/.test(err.message));
        });
    });

    describe('MakeApiCall', () => {

        it('refuses another host, credentials and protocol-relative URLs without a request', async () => {
            for (const url of ['https://evil.example/v4/domains', '//evil.example/x', 'https://user:pw@api.mailgun.net/v4/domains', 'https://api.eu.mailgun.net/v4/domains']) {
                const context = createContext({ content: { url, method: 'GET' } });
                await assert.rejects(() => MakeApiCall.receive(context), CancelError);
                assert.strictEqual(context.requests.length, 0, url);
            }
        });

        it('sends a JSON object body as form data and keeps the Designer key-value inputs', async () => {
            const context = createContext({
                content: {
                    url: '/v3/mg.example.com/bounces', method: 'POST', body: '{"address":"a@example.com","code":"550"}',
                    parameters: '{"limit":"1"}', headers: '{"X-Test":"1"}'
                },
                responses: [{ status: 200, data: { message: 'ok' } }]
            });
            await MakeApiCall.receive(context);
            const request = context.requests[0];
            assert.strictEqual(request.url, 'https://api.mailgun.net/v3/mg.example.com/bounces');
            assert.deepStrictEqual(request.params, { limit: '1' });
            assert.strictEqual(request.headers['X-Test'], '1');
            assert.deepStrictEqual(multipartFields(request), [['address', 'a@example.com'], ['code', '550']]);
            assert.deepStrictEqual(context.sent[0].data, { statusCode: 200, headers: {}, body: { message: 'ok' } });
        });

        it('sends JSON when the Content-Type header asks for it', async () => {
            const context = createContext({
                content: { url: '/v3/mg.example.com/bounces', method: 'POST', body: '[{"address":"a@example.com"}]', headers: '{"Content-Type":"application/json"}' }
            });
            await MakeApiCall.receive(context);
            assert.deepStrictEqual(context.requests[0].data, [{ address: 'a@example.com' }]);
            assert.strictEqual(context.requests[0].headers['Content-Type'], 'application/json');
        });
    });

    describe('webhook triggers', () => {

        it('registers a domain webhook after reading the signing key', async () => {
            const context = createContext({
                properties: { domain: 'mg.example.com' },
                responses: [{ data: { http_signing_key: 'signing-key' } }, { data: { webhooks: {} } }]
            });
            await EmailDelivered.start(context);
            assert.strictEqual(context.requests[0].url, 'https://api.mailgun.net/v5/accounts/http_signing_key');
            assert.strictEqual(context.requests[1].url, 'https://api.mailgun.net/v4/domains/mg.example.com/webhooks');
            assert.strictEqual(context.requests[1].data, 'url=' + encodeURIComponent(context.getWebhookUrl()) + '&event_types=delivered');
            assert.deepStrictEqual(context.savedState, {
                domain: 'mg.example.com', url: context.getWebhookUrl(), signingKey: 'signing-key', eventTypes: ['delivered']
            });
        });

        it('registers an account webhook without a domain and removes it by ID', async () => {
            const context = createContext({
                properties: { failureType: 'permanent' },
                responses: [{ data: { http_signing_key: 'signing-key' } }, { data: { webhook_id: 'wh-1' } }]
            });
            await EmailFailed.start(context);
            assert.strictEqual(context.requests[1].url, 'https://api.mailgun.net/v1/webhooks');
            const fields = multipartFields(context.requests[1]);
            assert.deepStrictEqual(fields.filter(([name]) => name !== 'description'),
                [['url', context.getWebhookUrl()], ['event_types', 'permanent_fail']]);
            assert.strictEqual(context.savedState.webhookId, 'wh-1');

            const stopContext = createContext({ state: context.savedState, responses: [httpError(404, { Description: 'not found' })] });
            await EmailFailed.stop(stopContext);
            assert.strictEqual(stopContext.requests[0].method, 'DELETE');
            assert.strictEqual(stopContext.requests[0].url, 'https://api.mailgun.net/v1/webhooks/wh-1');
        });

        it('removes a domain webhook by its URL', async () => {
            const state = { domain: 'mg.example.com', url: 'https://hook.example/a?b=1', signingKey: 'k' };
            const context = createContext({ state });
            await EmailDelivered.stop(context);
            assert.strictEqual(context.requests[0].url,
                'https://api.mailgun.net/v4/domains/mg.example.com/webhooks?url=' + encodeURIComponent(state.url));
        });

        it('does not register when the signing key cannot be read', async () => {
            const context = createContext({ properties: { domain: 'mg.example.com' }, responses: [httpError(400, { message: 'could not get HSK for account' })] });
            await assert.rejects(() => EmailDelivered.start(context), /HSK/);
            assert.strictEqual(context.requests.length, 1);
        });

        it('emits a signed call, mapped like Find Events', async () => {
            const context = createContext({ state: { signingKey: 'signing-key' }, webhook: webhookCall('signing-key', DELIVERED) });
            await EmailDelivered.receive(context);
            assert.strictEqual(context.sent.length, 1);
            assert.deepStrictEqual(context.sent[0].data, lib.mapEvent(DELIVERED));
            assert.deepStrictEqual(context.responded, [{ body: undefined, status: 200 }]);
            assert.strictEqual(context.requests.length, 0);
        });

        it('fails closed: a wrong signature, no saved key or an old timestamp emit nothing', async () => {
            const old = String(Math.floor(Date.now() / 1000) - 10 * 60 * 60);
            const cases = [
                createContext({ state: { signingKey: 'signing-key' }, webhook: webhookCall('other-key', DELIVERED) }),
                createContext({ state: {}, webhook: webhookCall('signing-key', DELIVERED) }),
                createContext({ state: { signingKey: 'signing-key' }, webhook: webhookCall('signing-key', DELIVERED, { timestamp: old }) }),
                createContext({ state: { signingKey: 'signing-key' }, webhook: { headers: {}, data: { 'event-data': DELIVERED } } })
            ];
            for (const context of cases) {
                await EmailDelivered.receive(context);
                assert.strictEqual(context.sent.length, 0);
                assert.deepStrictEqual(context.responded, [{ body: { error: 'Forbidden' }, status: 403 }]);
            }
        });

        it('accepts the parent signature of a subaccount event and a raw JSON body', async () => {
            const timestamp = String(Math.floor(Date.now() / 1000));
            const body = {
                signature: { timestamp, token: 't1', signature: 'deadbeef', 'parent-signature': sign('primary-key', timestamp, 't1') },
                'event-data': DELIVERED
            };
            const context = createContext({ state: { signingKey: 'primary-key' }, webhook: { headers: {}, data: Buffer.from(JSON.stringify(body)) } });
            await EmailDelivered.receive(context);
            assert.strictEqual(context.sent.length, 1);
        });

        it('does not honour a token twice', async () => {
            const call = webhookCall('signing-key', DELIVERED, { token: 'same-token' });
            const context = createContext({ state: { signingKey: 'signing-key' }, webhook: call });
            await EmailDelivered.receive(context);
            await EmailDelivered.receive(context);
            assert.strictEqual(context.sent.length, 1);
            assert.strictEqual(context.responded.length, 2);
        });

        it('Email Failed emits only the selected severity', async () => {
            const failed = { ...DELIVERED, event: 'failed', severity: 'temporary', reason: 'generic' };
            const context = createContext({ properties: { failureType: 'permanent' }, state: { signingKey: 'k' }, webhook: webhookCall('k', failed) });
            await EmailFailed.receive(context);
            assert.strictEqual(context.sent.length, 0);
            const all = createContext({ properties: {}, state: { signingKey: 'k' }, webhook: webhookCall('k', failed) });
            await EmailFailed.receive(all);
            assert.strictEqual(all.sent[0].data.severity, 'temporary');
        });

        it('test() emits the newest event of the domain without writing state', async () => {
            const context = createContext({ properties: { domain: 'mg.example.com', failureType: 'permanent' }, responses: [{ data: { items: [{ ...DELIVERED, event: 'failed', severity: 'permanent' }] } }] });
            await EmailFailed.test(context);
            const url = new URL(context.requests[0].url);
            assert.strictEqual(url.searchParams.get('event'), 'failed');
            assert.strictEqual(url.searchParams.get('severity'), 'permanent');
            assert.strictEqual(url.searchParams.get('limit'), '1');
            assert.strictEqual(context.sent[0].port, 'out');
            assert.strictEqual(context.savedState, undefined);
        });

        it('test() throws when there is no such event', async () => {
            const context = createContext({ properties: { domain: 'mg.example.com' }, responses: [{ data: { items: [] } }] });
            await assert.rejects(() => EmailDelivered.test(context), CancelError);
            const noDomain = createContext({ properties: {} });
            await assert.rejects(() => EmailDelivered.test(noDomain), /Select a Domain/);
        });
    });
});
