'use strict';

const assert = require('assert');
const path = require('path');
const sinon = require('sinon');

const ROOT = path.join(__dirname, '../..');
const lib = require(path.join(ROOT, 'lib.js'));
const load = (name) => require(path.join(ROOT, 'core', name, name + '.js'));

class CancelError extends Error {}

const BASE = 'https://connect.getseam.com';

const createContext = (overrides = {}) => {

    let state = overrides.state;
    const sent = [];
    const cache = new Map();
    const context = {
        auth: { apiKey: 'seam_test_key' },
        config: {},
        properties: {},
        componentId: 'component-1',
        messages: { in: { content: {} } },
        CancelError,
        httpRequest: sinon.stub(),
        sendJson: sinon.stub().callsFake(async (data, port) => sent.push({ data, port })),
        setTimeout: sinon.stub().resolves('timeout-1'),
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

// Answer each Seam path with a body; record the calls.
const routeSeam = (context, routes) => {

    context.httpRequest.callsFake(async (options) => {
        const route = options.url.replace(BASE, '');
        const handler = routes[route];
        if (!handler) {
            throw new Error('unexpected request ' + options.url);
        }
        const body = typeof handler === 'function' ? handler(options.data) : handler;
        return { status: 200, headers: {}, data: body };
    });
};

const httpError = (status, error) => {

    const err = new Error('Request failed with status code ' + status);
    err.response = { status, data: { error, ok: false } };
    return err;
};

describe('appmixer.seam', function() {

    afterEach(() => sinon.restore());

    describe('lib.request', function() {

        it('POSTs JSON to the Seam API with the API key as a Bearer token', async function() {

            const context = createContext();
            context.httpRequest.resolves({ data: { ok: true, device: { device_id: 'd1' } } });

            const body = await lib.request(context, '/devices/get', { device_id: 'd1' });

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.method, 'POST');
            assert.strictEqual(options.url, BASE + '/devices/get');
            assert.strictEqual(options.headers.Authorization, 'Bearer seam_test_key');
            assert.deepStrictEqual(options.data, { device_id: 'd1' });
            assert.strictEqual(body.device.device_id, 'd1');
        });

        it('turns a Seam client error into a CancelError with Seam\'s message', async function() {

            const context = createContext();
            context.httpRequest.rejects(httpError(400, { type: 'invalid_input', message: 'reservation_key needs a reservation entrance' }));

            await assert.rejects(lib.request(context, '/access_grants/create', {}), (err) => {
                assert(err instanceof CancelError);
                assert.match(err.message, /400 \(invalid_input\): reservation_key needs a reservation entrance/);
                assert.strictEqual(err.status, 400);
                return true;
            });
        });

        it('leaves 429 and 5xx errors alone so the engine retries them', async function() {

            const context = createContext();
            const rateLimited = httpError(429, { type: 'rate_limited', message: 'slow down' });
            context.httpRequest.rejects(rateLimited);

            await assert.rejects(lib.request(context, '/locks/unlock_door', {}), (err) => err === rateLimited);
        });
    });

    describe('MakeApiCall', function() {

        it('refuses a URL on another host and sends nothing', async function() {

            const context = createContext({
                messages: { in: { content: { url: 'https://evil.example/devices/list', method: 'POST' } } }
            });

            await assert.rejects(load('MakeApiCall').receive(context), /must target https:\/\/connect\.getseam\.com/);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });

        it('sends the Designer key-value headers and parameters with the API key', async function() {

            const context = createContext({
                messages: {
                    in: {
                        content: {
                            url: '/devices/list',
                            method: 'POST',
                            headers: '{"X-Test":"1"}',
                            parameters: '{"a":"b"}',
                            body: '{"limit": 1}'
                        }
                    }
                }
            });
            context.httpRequest.resolves({ status: 200, headers: {}, data: { devices: [] } });

            await load('MakeApiCall').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, BASE + '/devices/list');
            assert.strictEqual(options.headers['X-Test'], '1');
            assert.strictEqual(options.headers.Authorization, 'Bearer seam_test_key');
            assert.deepStrictEqual(options.params, { a: 'b' });
            assert.deepStrictEqual(options.data, { limit: 1 });
            assert.strictEqual(context.sent[0].data.statusCode, 200);
        });
    });

    describe('CreateAccessGrant', function() {

        const grant = {
            access_grant_id: 'g1',
            access_grant_key: 'k1',
            reservation_key: 'r1',
            requested_access_methods: [{ mode: 'code' }],
            access_method_ids: ['m1'],
            errors: []
        };
        const input = {
            userIdentityId: 'u1',
            deviceIds: 'd1,d2',
            accessModes: ['code'],
            pinCode: '4829',
            startsAt: '2026-12-01T15:00:00.000Z',
            reservationKey: 'r1',
            accessGrantKey: 'k1',
            correlationId: 'corr-1'
        };

        it('creates the grant, emits it on "out" and the issued PIN code on "issued"', async function() {

            const context = createContext({ messages: { in: { content: input } } });
            let created;
            routeSeam(context, {
                '/access_grants/create': (data) => {
                    created = data;
                    return { access_grant: grant };
                },
                '/access_grants/get': { access_grant: grant },
                '/access_methods/list': { access_methods: [{ access_method_id: 'm1', mode: 'code', code: '4829', is_issued: true, errors: [] }] }
            });

            await load('CreateAccessGrant').receive(context);

            assert.deepStrictEqual(created.device_ids, ['d1', 'd2']);
            assert.strictEqual(created.user_identity_id, 'u1');
            assert.deepStrictEqual(created.requested_access_methods, [{ mode: 'code', code: '4829' }]);
            assert.strictEqual(created.reservation_key, 'r1');
            assert.deepStrictEqual(context.sent.map(s => s.port), ['out', 'issued']);
            assert.strictEqual(context.sent[0].data.correlationId, 'corr-1');
            assert.strictEqual(context.sent[1].data.code, '4829');
            assert.strictEqual(context.sent[1].data.correlationId, 'corr-1');
            assert.strictEqual(context.setTimeout.callCount, 0);
        });

        it('schedules a continuation when the credential is not issued yet, then emits "issued"', async function() {

            const context = createContext({ messages: { in: { content: { ...input, waitMinutes: 5 } } } });
            let issued = false;
            routeSeam(context, {
                '/access_grants/create': { access_grant: grant },
                '/access_grants/get': { access_grant: grant },
                '/access_methods/list': () => ({
                    access_methods: [{ access_method_id: 'm1', mode: 'code', code: issued ? '4829' : null, is_issued: issued, errors: [] }]
                })
            });

            await load('CreateAccessGrant').receive(context);
            assert.deepStrictEqual(context.sent.map(s => s.port), ['out']);
            assert.strictEqual(context.setTimeout.callCount, 1);
            const [payload, delay] = context.setTimeout.firstCall.args;
            assert.strictEqual(delay, 60000);
            assert.strictEqual(payload.correlationId, 'corr-1');

            issued = true;
            context.messages = { timeout: { content: payload } };
            await load('CreateAccessGrant').receive(context);
            assert.deepStrictEqual(context.sent.map(s => s.port), ['out', 'issued']);
            assert.strictEqual(context.sent[1].data.correlationId, 'corr-1');
        });

        it('emits "pending" when the wait is over and Seam has not issued the credential', async function() {

            const context = createContext({
                messages: { timeout: { content: { accessGrantId: 'g1', correlationId: 'corr-1', deadline: Date.now() - 1 } } }
            });
            routeSeam(context, {
                '/access_grants/get': { access_grant: grant },
                '/access_methods/list': { access_methods: [{ access_method_id: 'm1', mode: 'code', is_issued: false, errors: [] }] }
            });

            await load('CreateAccessGrant').receive(context);

            assert.deepStrictEqual(context.sent.map(s => s.port), ['pending']);
            assert.strictEqual(context.sent[0].data.access_grant_id, 'g1');
        });

        it('fails with the Seam error when an access method could not be issued', async function() {

            const context = createContext({
                messages: { timeout: { content: { accessGrantId: 'g1', deadline: Date.now() + 60000 } } }
            });
            routeSeam(context, {
                '/access_grants/get': { access_grant: grant },
                '/access_methods/list': {
                    access_methods: [{ mode: 'code', is_issued: false, errors: [{ error_code: 'failed_to_issue', message: 'Lock offline' }] }]
                }
            });

            await assert.rejects(load('CreateAccessGrant').receive(context), /code: Lock offline/);
        });

        it('needs a door and a guest before it calls Seam', async function() {

            const noDoor = createContext({ messages: { in: { content: { userIdentityId: 'u1', accessModes: 'code' } } } });
            await assert.rejects(load('CreateAccessGrant').receive(noDoor), /Devices, Entrances or Spaces/);

            const noGuest = createContext({ messages: { in: { content: { spaceIds: ['s1'], accessModes: 'code' } } } });
            await assert.rejects(load('CreateAccessGrant').receive(noGuest), /User Identity/);

            assert.strictEqual(noDoor.httpRequest.callCount + noGuest.httpRequest.callCount, 0);
        });

        it('sends an inline guest when no user identity is given', async function() {

            const context = createContext({
                messages: { in: { content: { guestFullName: 'Jane Doe', guestEmail: 'jane@example.com', spaceIds: 's1', accessModes: 'mobile_key', waitMinutes: 0 } } }
            });
            let created;
            routeSeam(context, {
                '/access_grants/create': (data) => {
                    created = data;
                    return { access_grant: { ...grant, requested_access_methods: [{ mode: 'mobile_key' }] } };
                },
                '/access_grants/get': { access_grant: grant },
                '/access_methods/list': { access_methods: [] }
            });

            await load('CreateAccessGrant').receive(context);

            assert.deepStrictEqual(created.user_identity, { full_name: 'Jane Doe', email_address: 'jane@example.com' });
            assert.deepStrictEqual(created.space_ids, ['s1']);
            assert.deepStrictEqual(created.requested_access_methods, [{ mode: 'mobile_key' }]);
            assert.deepStrictEqual(context.sent.map(s => s.port), ['out', 'pending']);
        });
    });

    describe('UnlockDoor / LockDoor', function() {

        beforeEach(() => sinon.stub(lib, 'sleep').resolves());

        it('emits once the action attempt succeeds', async function() {

            const context = createContext({ messages: { in: { content: { deviceId: 'd1' } } } });
            let reads = 0;
            routeSeam(context, {
                '/locks/unlock_door': { action_attempt: { action_attempt_id: 'a1', action_type: 'UNLOCK_DOOR', status: 'pending' } },
                '/action_attempts/get': () => {
                    reads++;
                    return {
                        action_attempt: reads < 2
                            ? { action_attempt_id: 'a1', action_type: 'UNLOCK_DOOR', status: 'pending' }
                            : { action_attempt_id: 'a1', action_type: 'UNLOCK_DOOR', status: 'success', result: { was_confirmed_by_device: true } }
                    };
                }
            });

            await load('UnlockDoor').receive(context);

            assert.deepStrictEqual(context.sent[0].data, {
                device_id: 'd1',
                action_attempt_id: 'a1',
                action_type: 'UNLOCK_DOOR',
                status: 'success',
                was_confirmed_by_device: true
            });
        });

        it('fails with the lock error', async function() {

            const context = createContext({ messages: { in: { content: { deviceId: 'd1' } } } });
            routeSeam(context, {
                '/locks/lock_door': {
                    action_attempt: { action_attempt_id: 'a1', status: 'error', error: { type: 'lock_jammed', message: 'The lock is jammed' } }
                }
            });

            await assert.rejects(load('LockDoor').receive(context), /Lock failed: The lock is jammed/);
        });

        it('continues with a timeout while the lock has not answered', async function() {

            const context = createContext({ messages: { in: { content: { deviceId: 'd1' } } } });
            const pendingAttempt = { action_attempt: { action_attempt_id: 'a1', status: 'pending' } };
            routeSeam(context, { '/locks/unlock_door': pendingAttempt, '/action_attempts/get': pendingAttempt });

            await load('UnlockDoor').receive(context);

            assert.strictEqual(context.sent.length, 0);
            const [payload, delay] = context.setTimeout.firstCall.args;
            assert.strictEqual(delay, 60000);
            assert.strictEqual(payload.actionAttemptId, 'a1');
            assert.strictEqual(payload.deviceId, 'd1');

            context.messages = { timeout: { content: { ...payload, deadline: Date.now() - 1 } } };
            await assert.rejects(load('UnlockDoor').receive(context), /still pending/);
        });
    });

    describe('EncodeAccessMethod', function() {

        beforeEach(() => sinon.stub(lib, 'sleep').resolves());

        const input = { accessMethodId: 'am1', encoderId: 'enc1' };

        it('encodes the access method and emits the encoded card', async function() {

            const context = createContext({ messages: { in: { content: input } } });
            let encodeBody;
            routeSeam(context, {
                '/access_methods/encode': (data) => {
                    encodeBody = data;
                    return { action_attempt: { action_attempt_id: 'a1', status: 'pending' } };
                },
                '/action_attempts/get': {
                    action_attempt: {
                        action_attempt_id: 'a1',
                        status: 'success',
                        result: {
                            acs_credential_id: 'cred1',
                            card_number: '65411202',
                            external_type: 'salto_ks_tag',
                            external_type_display_name: 'Salto KS Tag',
                            is_issued: true,
                            issued_at: '2026-12-04T09:14:57.018Z'
                        }
                    }
                }
            });

            await load('EncodeAccessMethod').receive(context);

            assert.deepStrictEqual(encodeBody, { access_method_id: 'am1', acs_encoder_id: 'enc1' });
            assert.deepStrictEqual(context.sent[0], {
                port: 'out',
                data: {
                    access_method_id: 'am1',
                    acs_encoder_id: 'enc1',
                    action_attempt_id: 'a1',
                    status: 'success',
                    acs_credential_id: 'cred1',
                    card_number: '65411202',
                    external_type: 'salto_ks_tag',
                    external_type_display_name: 'Salto KS Tag',
                    is_issued: true,
                    issued_at: '2026-12-04T09:14:57.018Z'
                }
            });
        });

        it('fails with the encoder error', async function() {

            const context = createContext({ messages: { in: { content: input } } });
            routeSeam(context, {
                '/access_methods/encode': {
                    action_attempt: { action_attempt_id: 'a1', status: 'error', error: { type: 'no_credential_on_encoder', message: 'No card on the encoder' } }
                }
            });

            await assert.rejects(load('EncodeAccessMethod').receive(context), /Encoding failed: No card on the encoder/);
        });

        it('continues with a timeout while no card has been encoded', async function() {

            const context = createContext({ messages: { in: { content: input } } });
            const pendingAttempt = { action_attempt: { action_attempt_id: 'a1', status: 'pending' } };
            routeSeam(context, { '/access_methods/encode': pendingAttempt, '/action_attempts/get': pendingAttempt });

            await load('EncodeAccessMethod').receive(context);

            assert.strictEqual(context.sent.length, 0);
            const [payload, delay] = context.setTimeout.firstCall.args;
            assert.strictEqual(delay, 60000);
            assert.strictEqual(payload.actionAttemptId, 'a1');
            assert.strictEqual(payload.accessMethodId, 'am1');
            assert.strictEqual(payload.encoderId, 'enc1');

            context.messages = { timeout: { content: { ...payload, deadline: Date.now() - 1 } } };
            await assert.rejects(load('EncodeAccessMethod').receive(context), /still pending/);
        });

        it('needs an access method and an encoder before it calls Seam', async function() {

            const context = createContext({ messages: { in: { content: { accessMethodId: 'am1' } } } });

            await assert.rejects(load('EncodeAccessMethod').receive(context), /Encoder is required/);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });

        it('ListEncoders offers the encoders as options', async function() {

            const context = createContext({ properties: { isSource: true } });
            routeSeam(context, {
                '/acs/encoders/list': { acs_encoders: [{ acs_encoder_id: 'enc1', display_name: 'Front Desk', acs_system_id: 's1' }] }
            });

            await load('ListEncoders').receive(context);

            assert.deepStrictEqual(load('ListEncoders').toSelectArray(context.sent[0].data), [{ label: 'Front Desk', value: 'enc1' }]);
        });
    });

    describe('webhook triggers', function() {

        const event = { event_id: 'e1', event_type: 'lock.unlocked', device_id: 'd1', connected_account_id: 'c1' };

        it('registers a webhook with a token in the URL and the selected event types', async function() {

            const context = createContext({ properties: { eventTypes: ['lock.unlocked'] } });
            let registered;
            routeSeam(context, {
                '/webhooks/create': (data) => {
                    registered = data;
                    return { webhook: { webhook_id: 'w1', url: data.url } };
                }
            });

            await load('LockEvent').start(context);

            const { webhookId, token } = context.getState();
            assert.strictEqual(webhookId, 'w1');
            assert.strictEqual(registered.url, 'https://api.appmixer.example/flows/1/components/2?token=' + token);
            assert.deepStrictEqual(registered.event_types, ['lock.unlocked']);
        });

        it('rejects a call without the token and emits nothing', async function() {

            const context = createContext({
                state: { webhookId: 'w1', token: 'secret-token' },
                messages: { webhook: { content: { query: { token: 'wrong-token!' }, data: event } } }
            });

            await load('LockEvent').receive(context);

            assert.strictEqual(context.sent.length, 0);
            assert.deepStrictEqual(context.response.firstCall.args, [{ error: 'Forbidden' }, 403]);
        });

        it('emits a matching event once and ignores a redelivery', async function() {

            const context = createContext({
                state: { webhookId: 'w1', token: 'secret-token' },
                properties: { deviceId: 'd1' },
                messages: { webhook: { content: { query: { token: 'secret-token' }, data: event } } }
            });

            await load('LockEvent').receive(context);
            await load('LockEvent').receive(context);

            assert.strictEqual(context.sent.length, 1);
            assert.strictEqual(context.sent[0].data.event_id, 'e1');
            assert.strictEqual(context.response.callCount, 2);
        });

        it('drops events of another device or another type', async function() {

            const context = createContext({
                state: { webhookId: 'w1', token: 'secret-token' },
                properties: { deviceId: 'd2', eventTypes: ['lock.unlocked'] },
                messages: { webhook: { content: { query: { token: 'secret-token' }, data: event } } }
            });
            await load('LockEvent').receive(context);

            context.properties = { eventTypes: 'lock.locked' };
            await load('LockEvent').receive(context);

            assert.strictEqual(context.sent.length, 0);
        });

        it('deletes the webhook on stop and tolerates one that is already gone', async function() {

            const context = createContext({ state: { webhookId: 'w1', token: 't' } });
            context.httpRequest.rejects(httpError(404, { type: 'webhook_not_found', message: 'Webhook not found' }));

            await load('AccessMethodIssued').stop(context);

            assert.deepStrictEqual(context.httpRequest.firstCall.args[0].data, { webhook_id: 'w1' });
        });

        it('test() reads the newest event of the trigger\'s types and writes no state', async function() {

            const context = createContext({ properties: { deviceId: 'd1' } });
            let query;
            routeSeam(context, {
                '/events/list': (data) => {
                    query = data;
                    return { events: [event] };
                }
            });
            const saveState = sinon.spy(context, 'saveState');

            await load('LockEvent').test(context);

            assert.strictEqual(query.limit, 1);
            assert.strictEqual(query.device_id, 'd1');
            assert.strictEqual(query.event_types.length, 6);
            assert.strictEqual(context.sent[0].data.event_id, 'e1');
            assert.strictEqual(saveState.callCount, 0);
        });

        it('test() throws when there is no event to show', async function() {

            const context = createContext();
            routeSeam(context, { '/events/list': { events: [] } });

            await assert.rejects(load('AccessIssueProblem').test(context), CancelError);
        });
    });

    describe('Find and dropdown sources', function() {

        it('FindDevices sends the filters with one page of 500 and fires notFound on no match', async function() {

            const context = createContext({ messages: { in: { content: { manufacturer: 'august', outputType: 'first' } } } });
            let query;
            routeSeam(context, {
                '/devices/list': (data) => {
                    query = data;
                    return { devices: [] };
                }
            });

            await load('FindDevices').receive(context);

            assert.deepStrictEqual(query, { manufacturer: 'august', limit: 500 });
            assert.strictEqual(context.sent[0].port, 'notFound');
        });

        it('a private source returns no options instead of failing in the inspector', async function() {

            const context = createContext({ properties: { isSource: true } });
            context.httpRequest.rejects(httpError(401, { type: 'unauthorized', message: 'bad key' }));

            await load('ListDevices').receive(context);

            assert.deepStrictEqual(context.sent[0].data, { items: [] });
        });

        it('a private source caches its answer', async function() {

            const context = createContext({ properties: { isSource: true } });
            routeSeam(context, { '/spaces/list': { spaces: [{ space_id: 's1', name: 'Room 204', display_name: 'Room 204' }] } });

            await load('ListSpaces').receive(context);
            await load('ListSpaces').receive(context);

            assert.strictEqual(context.httpRequest.callCount, 1);
            assert.deepStrictEqual(load('ListSpaces').toSelectArray(context.sent[1].data), [{ label: 'Room 204', value: 's1' }]);
        });
    });
});
