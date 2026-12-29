'use strict';

const assert = require('assert');
const crypto = require('crypto');
const path = require('path');
const sinon = require('sinon');

const ROOT = path.join(__dirname, '../..');
const lib = require(path.join(ROOT, 'lib.js'));
const load = (name) => require(path.join(ROOT, 'core', name, name + '.js'));

class CancelError extends Error {}

const createContext = (overrides = {}) => {

    let state = overrides.state;
    const cache = new Map();
    const context = {
        auth: { apiKey: 'ml_test_key' },
        flowId: 'flow-1',
        componentId: 'component-1',
        properties: {},
        messages: { in: { content: {} } },
        CancelError,
        httpRequest: sinon.stub().resolves({ data: {} }),
        sendJson: sinon.stub().resolves(),
        response: sinon.stub().resolves(),
        getWebhookUrl: () => 'https://api.example.com/flows/flow-1/components/component-1',
        loadState: async () => state,
        saveState: async (value) => {
            state = value;
        },
        lock: async () => ({ unlock: async () => {} }),
        staticCache: {
            get: async (key) => cache.get(key),
            set: async (key, value) => cache.set(key, value)
        },
        log: sinon.stub().resolves(),
        ...overrides
    };
    context.getState = () => state;
    return context;
};

const SUBSCRIBER = {
    id: '100000000000000000',
    email: 'john.doe@example.com',
    status: 'active',
    source: 'api',
    sent: 5,
    opens_count: 0,
    clicks_count: 0,
    open_rate: 0,
    click_rate: 0,
    ip_address: null,
    subscribed_at: '2024-05-08T08:26:04.000000Z',
    unsubscribed_at: null,
    created_at: '2024-05-08T08:26:04.000000Z',
    updated_at: '2024-05-28T10:30:29.000000Z',
    deleted_at: null,
    forget_at: null,
    fields: { name: 'John', last_name: 'Doe' },
    opted_in_at: null,
    optin_ip: null
};

const sign = (secret, body) => crypto.createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex');

const webhookContext = (body, { secret = 'whsecret', signature } = {}) => createContext({
    state: { webhookId: '42', secret },
    messages: {
        webhook: {
            content: {
                data: body,
                headers: signature === null ? {} : { 'Signature': signature || sign(secret, body) }
            }
        }
    }
});

describe('appmixer.mailerlite', function() {

    afterEach(() => sinon.restore());

    describe('lib', function() {

        it('formats dates as yyyy-MM-dd HH:mm:ss in UTC', function() {

            assert.strictEqual(lib.toApiDateTime('2026-03-04T05:06:07.000Z'), '2026-03-04 05:06:07');
            assert.strictEqual(lib.toApiDateTime('2026-03-04 05:06:07'), '2026-03-04 05:06:07');
            assert.strictEqual(lib.toApiDateTime('not a date'), null);
        });

        it('reads key-value inputs as the Designer stores them, as objects and as rows', function() {

            assert.deepStrictEqual(lib.parseKeyValue('{"last_name":"Doe","company":"Acme"}'), { last_name: 'Doe', company: 'Acme' });
            assert.deepStrictEqual(lib.parseKeyValue({ phone: '555' }), { phone: '555' });
            assert.deepStrictEqual(lib.parseKeyValue([{ key: 'city', value: 'Prague' }]), { city: 'Prague' });
            assert.deepStrictEqual(lib.parseKeyValue(''), {});
            assert.strictEqual(lib.parseKeyValue('not json'), null);
        });

        it('reads group IDs from the expression input, an array and a comma-separated string', function() {

            assert.deepStrictEqual(lib.groupIds({ AND: [{ groups_item: '1' }, { groups_item: '' }, { groups_item: 2 }] }), ['1', '2']);
            assert.deepStrictEqual(lib.groupIds(['3', '4']), ['3', '4']);
            assert.deepStrictEqual(lib.groupIds('5, 6'), ['5', '6']);
            assert.deepStrictEqual(lib.groupIds(undefined), []);
        });
    });

    describe('CreateSubscriber', function() {

        it('sends custom fields, name, status and groups', async function() {

            const context = createContext();
            context.httpRequest.resolves({ data: { data: { id: '1', email: 'a@example.com' } } });
            context.messages.in.content = {
                email: 'a@example.com',
                name: 'Jane',
                fields: '{"last_name":"Doe","name":"ignored"}',
                status: 'unsubscribed',
                groups: { AND: [{ groups_item: '11' }] }
            };

            await load('CreateSubscriber').receive(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.strictEqual(request.method, 'POST');
            assert.strictEqual(request.url, 'https://connect.mailerlite.com/api/subscribers');
            assert.deepStrictEqual(request.data, {
                email: 'a@example.com',
                fields: { last_name: 'Doe', name: 'Jane' },
                status: 'unsubscribed',
                groups: ['11']
            });
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{ id: '1', email: 'a@example.com' }, 'out']);
        });

        it('sends only the email when nothing else is set', async function() {

            const context = createContext();
            context.httpRequest.resolves({ data: { data: { id: '1' } } });
            context.messages.in.content = { email: 'a@example.com' };

            await load('CreateSubscriber').receive(context);

            assert.deepStrictEqual(context.httpRequest.firstCall.args[0].data, { email: 'a@example.com' });
        });

        it('rejects custom fields that are not key-value pairs', async function() {

            const context = createContext();
            context.messages.in.content = { email: 'a@example.com', fields: 'last_name=Doe' };

            await assert.rejects(load('CreateSubscriber').receive(context), CancelError);
            assert(context.httpRequest.notCalled);
        });
    });

    describe('FindSubscribers', function() {

        it('filters by group', async function() {

            const context = createContext();
            context.httpRequest.resolves({ data: { data: [SUBSCRIBER] } });
            context.messages.in.content = { group: 'Customers', status: 'active', outputType: 'first' };

            await load('FindSubscribers').receive(context);

            const { params } = context.httpRequest.firstCall.args[0];
            assert.strictEqual(params['filter[group]'], 'Customers');
            assert.strictEqual(params['filter[status]'], 'active');
            assert.strictEqual(context.sendJson.firstCall.args[0].id, SUBSCRIBER.id);
        });
    });

    describe('UpdateSubscriber', function() {

        it('sends PUT /subscribers/{id} with the filled-in inputs only', async function() {

            const context = createContext();
            context.messages.in.content = {
                subscriberId: '777',
                name: 'Janet',
                fields: '{"company":"Acme"}',
                groups: { AND: [{ groups_item: '1' }, { groups_item: '2' }] },
                status: 'unsubscribed',
                subscribedAt: '2026-01-02T03:04:05.000Z',
                ipAddress: '198.51.100.23',
                optedInAt: '2026-01-02 04:00:00',
                optinIp: '198.51.100.24'
            };

            await load('UpdateSubscriber').receive(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.strictEqual(request.method, 'PUT');
            assert.strictEqual(request.url, 'https://connect.mailerlite.com/api/subscribers/777');
            assert.strictEqual(request.headers.Authorization, 'Bearer ml_test_key');
            assert.deepStrictEqual(request.data, {
                fields: { company: 'Acme', name: 'Janet' },
                groups: ['1', '2'],
                status: 'unsubscribed',
                subscribed_at: '2026-01-02 03:04:05',
                opted_in_at: '2026-01-02 04:00:00',
                ip_address: '198.51.100.23',
                optin_ip: '198.51.100.24'
            });
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{}, 'out']);
        });

        it('leaves groups untouched when no group is given', async function() {

            const context = createContext();
            context.messages.in.content = { subscriberId: '777', status: 'active', groups: { AND: [{ groups_item: '' }] } };

            await load('UpdateSubscriber').receive(context);

            assert.deepStrictEqual(context.httpRequest.firstCall.args[0].data, { status: 'active' });
        });

        it('requires the subscriber ID and at least one change', async function() {

            const update = load('UpdateSubscriber');
            const missingId = createContext();
            missingId.messages.in.content = { status: 'active' };
            await assert.rejects(update.receive(missingId), /Subscriber ID is required/);

            const nothing = createContext();
            nothing.messages.in.content = { subscriberId: '777' };
            await assert.rejects(update.receive(nothing), /at least one field/);

            const badDate = createContext();
            badDate.messages.in.content = { subscriberId: '777', subscribedAt: 'yesterday' };
            await assert.rejects(update.receive(badDate), /Subscribed At must be a valid date/);
            assert(missingId.httpRequest.notCalled && nothing.httpRequest.notCalled && badDate.httpRequest.notCalled);
        });
    });

    describe('AddSubscriberToGroup / RemoveSubscriberFromGroup', function() {

        it('assigns the subscriber and emits the group', async function() {

            const context = createContext();
            const group = { id: '9', name: 'Customers' };
            context.httpRequest.resolves({ data: { data: group } });
            context.messages.in.content = { subscriberId: '777', groupId: '9' };

            await load('AddSubscriberToGroup').receive(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.strictEqual(request.method, 'POST');
            assert.strictEqual(request.url, 'https://connect.mailerlite.com/api/subscribers/777/groups/9');
            assert.deepStrictEqual(context.sendJson.firstCall.args, [group, 'out']);
        });

        it('unassigns the subscriber and emits an empty object', async function() {

            const context = createContext();
            context.httpRequest.resolves({ status: 204, data: '' });
            context.messages.in.content = { subscriberId: '777', groupId: '9' };

            await load('RemoveSubscriberFromGroup').receive(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.strictEqual(request.method, 'DELETE');
            assert.strictEqual(request.url, 'https://connect.mailerlite.com/api/subscribers/777/groups/9');
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{}, 'out']);
        });

        it('requires both IDs', async function() {

            for (const name of ['AddSubscriberToGroup', 'RemoveSubscriberFromGroup']) {
                const context = createContext();
                context.messages.in.content = { subscriberId: '777' };
                await assert.rejects(load(name).receive(context), /Group ID is required/);
                assert(context.httpRequest.notCalled);
            }
        });
    });

    describe('webhook triggers', function() {

        it('start() registers a webhook for the event and keeps its ID and secret', async function() {

            const context = createContext();
            context.httpRequest.resolves({ data: { data: { id: '68074372004316503', secret: 'abc123' } } });

            await load('NewSubscriber').start(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.strictEqual(request.method, 'POST');
            assert.strictEqual(request.url, 'https://connect.mailerlite.com/api/webhooks');
            assert.deepStrictEqual(request.data.events, ['subscriber.created']);
            assert.strictEqual(request.data.url, context.getWebhookUrl());
            assert.strictEqual(request.data.batchable, false);
            assert.deepStrictEqual(context.getState(), { webhookId: '68074372004316503', secret: 'abc123' });

            const unsubscribed = createContext();
            unsubscribed.httpRequest.resolves({ data: { data: { id: '1', secret: 's' } } });
            await load('SubscriberUnsubscribed').start(unsubscribed);
            assert.deepStrictEqual(unsubscribed.httpRequest.firstCall.args[0].data.events, ['subscriber.unsubscribed']);
        });

        it('stop() deletes the webhook and tolerates one that is already gone', async function() {

            const context = createContext({ state: { webhookId: '42', secret: 's' } });
            await load('NewSubscriber').stop(context);
            const request = context.httpRequest.firstCall.args[0];
            assert.strictEqual(request.method, 'DELETE');
            assert.strictEqual(request.url, 'https://connect.mailerlite.com/api/webhooks/42');

            const gone = createContext({ state: { webhookId: '42' } });
            const notFound = Object.assign(new Error('Not Found'), { response: { status: 404 } });
            gone.httpRequest.rejects(notFound);
            await load('NewSubscriber').stop(gone);

            const failing = createContext({ state: { webhookId: '42' } });
            failing.httpRequest.rejects(Object.assign(new Error('Server Error'), { response: { status: 500 } }));
            await assert.rejects(load('NewSubscriber').stop(failing), /Server Error/);
        });

        it('emits a signed subscriber.created call', async function() {

            const body = { ...SUBSCRIBER, event: 'subscriber.created', account_id: 0 };
            const context = webhookContext(body);

            await load('NewSubscriber').receive(context);

            assert(context.sendJson.calledOnce);
            const [output, port] = context.sendJson.firstCall.args;
            assert.strictEqual(port, 'out');
            assert.strictEqual(output.id, SUBSCRIBER.id);
            assert.strictEqual(output.email, SUBSCRIBER.email);
            assert.strictEqual(output.event, 'subscriber.created');
            assert.strictEqual(output.account_id, undefined);
            assert.strictEqual(output.deleted_at, undefined);
            assert.deepStrictEqual(context.response.firstCall.args, [{}]);
        });

        it('rejects a call with a wrong or missing signature and emits nothing', async function() {

            const body = { ...SUBSCRIBER, event: 'subscriber.created' };
            for (const context of [
                webhookContext(body, { signature: sign('other-secret', body) }),
                webhookContext(body, { signature: null }),
                createContext({ state: {}, messages: { webhook: { content: { data: body, headers: { signature: sign('whsecret', body) } } } } })
            ]) {
                await load('NewSubscriber').receive(context);
                assert(context.sendJson.notCalled);
                assert.strictEqual(context.response.firstCall.args[1], 401);
            }
        });

        it('verifies the signature over the raw body when the engine provides it', function() {

            const raw = '{"id":"1","email":"a@example.com","event":"subscriber.created"}';
            const signature = crypto.createHmac('sha256', 'whsecret').update(raw).digest('hex');
            assert.strictEqual(lib.verifySignature('whsecret', {
                data: JSON.parse(raw), rawBody: Buffer.from(raw), headers: { signature }
            }), true);
        });

        it('ignores other events and repeated deliveries', async function() {

            const other = { ...SUBSCRIBER, event: 'subscriber.updated' };
            const otherContext = webhookContext(other);
            await load('NewSubscriber').receive(otherContext);
            assert(otherContext.sendJson.notCalled);

            const body = { ...SUBSCRIBER, event: 'subscriber.unsubscribed', status: 'unsubscribed' };
            const context = webhookContext(body);
            const trigger = load('SubscriberUnsubscribed');
            await trigger.receive(context);
            context.response.resetHistory();
            await trigger.receive(context);
            assert(context.sendJson.calledOnce);
            assert.strictEqual(context.sendJson.firstCall.args[0].status, 'unsubscribed');
            assert.deepStrictEqual(context.response.firstCall.args, [{}]);
        });

        it('test() emits the newest subscriber in the shape receive() emits, without touching state', async function() {

            const context = createContext();
            const listed = { ...SUBSCRIBER };
            delete listed.deleted_at;
            delete listed.forget_at;
            context.httpRequest.resolves({ data: { data: [listed] } });
            context.saveState = sinon.stub();

            await load('NewSubscriber').test(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.strictEqual(request.method, 'GET');
            assert.deepStrictEqual(request.params, { limit: 1, sort: '-created_at' });
            const expected = lib.toSubscriberEvent({ ...SUBSCRIBER, account_id: 0 }, 'subscriber.created');
            assert.deepStrictEqual(context.sendJson.firstCall.args, [expected, 'out']);
            assert(context.saveState.notCalled);
        });

        it('test() of Subscriber Unsubscribed reads unsubscribed subscribers and throws when there is none', async function() {

            const context = createContext();
            context.httpRequest.resolves({ data: { data: [] } });

            await assert.rejects(load('SubscriberUnsubscribed').test(context), CancelError);
            assert.deepStrictEqual(context.httpRequest.firstCall.args[0].params,
                { limit: 1, sort: '-unsubscribed_at', 'filter[status]': 'unsubscribed' });
        });
    });
});
