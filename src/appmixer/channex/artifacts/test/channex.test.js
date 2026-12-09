'use strict';

const assert = require('assert');
const lib = require('../../lib');
const auth = require('../../auth');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const FindAvailability = require('../../core/FindAvailability/FindAvailability');
const FindRatesAndRestrictions = require('../../core/FindRatesAndRestrictions/FindRatesAndRestrictions');
const UpdateRatesAndRestrictions = require('../../core/UpdateRatesAndRestrictions/UpdateRatesAndRestrictions');
const UpdateAvailability = require('../../core/UpdateAvailability/UpdateAvailability');
const CreateBooking = require('../../core/CreateBooking/CreateBooking');
const NewBookingRevision = require('../../core/NewBookingRevision/NewBookingRevision');
const AriChanged = require('../../core/AriChanged/AriChanged');
const ChannelSyncError = require('../../core/ChannelSyncError/ChannelSyncError');

const SECRET = 's3cret';

function createContext(options = {}) {

    const { handler = () => ({ data: {} }), content, properties = {}, state = {}, webhook, authData } = options;

    let stored = { ...state };
    const context = {
        auth: authData || { environment: 'production', apiKey: 'key-1' },
        properties,
        state: stored,
        componentId: 'component-1',
        messages: {},
        requests: [],
        sent: [],
        responses: [],
        CancelError: class CancelError extends Error {},
        config: {},
        staticCache: { get: async () => null, set: async () => {} },
        lock: async () => ({ unlock: async () => {} }),
        log: async () => {},
        getWebhookUrl: () => 'https://appmixer.example.com/flows/1/components/1',
        loadState: async () => ({ ...stored }),
        saveState: async value => {
            stored = { ...value };
            context.state = stored;
        },
        httpRequest: async options => {
            context.requests.push(options);
            context.requests[context.requests.length - 1].afterSends = context.sent.length;
            return handler(options, context);
        },
        sendJson: async (data, port) => {
            context.sent.push({ data, port });
        },
        response: async (body, status) => {
            context.responses.push({ body, status: status || 200 });
        }
    };
    if (content) {
        context.messages.in = { content };
    }
    if (webhook) {
        context.messages.webhook = { content: webhook };
    }
    context.getState = () => stored;
    return context;
}

function bookingWebhook(revisionId, { secret = SECRET, event = 'booking_new', propertyId = 'p1' } = {}) {

    return {
        headers: secret ? { 'X-Appmixer-Secret': secret } : {},
        data: { event, property_id: propertyId, payload: { booking_id: 'b1', property_id: propertyId, revision_id: revisionId } }
    };
}

function revisionResource(id, { status = 'new', propertyId = 'p1', insertedAt = '2026-11-30T18:00:00.000000' } = {}) {

    return { id, type: 'booking_revision', attributes: { id, booking_id: 'b-' + id, property_id: propertyId, status, inserted_at: insertedAt } };
}

describe('channex', () => {

    describe('lib.resolveApiUrl', () => {

        const ctx = env => ({ auth: { environment: env }, CancelError: class CancelError extends Error {} });

        it('resolves a relative path against /api/v1 of the account environment', () => {

            assert.strictEqual(lib.resolveApiUrl(ctx('production'), '/properties'), 'https://app.channex.io/api/v1/properties');
            assert.strictEqual(lib.resolveApiUrl(ctx('production'), 'properties'), 'https://app.channex.io/api/v1/properties');
            assert.strictEqual(lib.resolveApiUrl(ctx('staging'), '/api/v1/whoami'), 'https://staging.channex.io/api/v1/whoami');
        });

        it('accepts an absolute URL on the account server only', () => {

            assert.strictEqual(lib.resolveApiUrl(ctx('staging'), 'https://staging.channex.io/api/v1/properties'), 'https://staging.channex.io/api/v1/properties');
            assert.throws(() => lib.resolveApiUrl(ctx('production'), 'https://staging.channex.io/api/v1/properties'));
            assert.throws(() => lib.resolveApiUrl(ctx('production'), 'https://evil.example.com/api/v1/properties'));
            assert.throws(() => lib.resolveApiUrl(ctx('production'), '//evil.example.com/x'));
            assert.throws(() => lib.resolveApiUrl(ctx('production'), 'https://user:pass@app.channex.io/api/v1'));
        });

        it('rejects an unknown environment', () => {

            assert.throws(() => lib.apiOrigin('https://evil.example.com'));
        });
    });

    describe('MakeApiCall', () => {

        it('sends the API key header and pins the host', async () => {

            const context = createContext({
                content: { url: '/properties', method: 'GET', headers: '{"x-test":"1","user-api-key":"other"}' },
                handler: () => ({ status: 200, headers: {}, data: { data: [] } })
            });
            await MakeApiCall.receive(context);
            assert.strictEqual(context.requests[0].url, 'https://app.channex.io/api/v1/properties');
            assert.strictEqual(context.requests[0].headers['user-api-key'], 'key-1');
            assert.strictEqual(context.requests[0].headers['x-test'], '1');
        });
    });

    describe('auth', () => {

        it('validate calls /whoami of the selected environment and maps 401', async () => {

            const requests = [];
            const context = {
                environment: 'staging',
                apiKey: 'bad',
                httpRequest: async options => {
                    requests.push(options);
                    const err = new Error('401');
                    err.response = { status: 401, data: { errors: { code: 'unauthorized' } } };
                    throw err;
                }
            };
            await assert.rejects(() => auth.definition.validate(context), /Invalid Channex API key/);
            assert.strictEqual(requests[0].url, 'https://staging.channex.io/api/v1/whoami');
            assert.strictEqual(requests[0].headers['user-api-key'], 'bad');
        });
    });

    describe('lib.toCsv', () => {

        it('quotes commas, quotes and line breaks', () => {

            const csv = lib.toCsv([{ a: 'x,y', b: 'say "hi"', c: 'l1\nl2', d: null }]);
            assert.strictEqual(csv, 'a,b,c,d\n"x,y","say ""hi""","l1\nl2",');
        });
    });

    describe('FindAvailability and FindRatesAndRestrictions', () => {

        it('flattens availability into rows and filters by room type', async () => {

            const context = createContext({
                content: { propertyId: 'p1', roomTypeId: 'rt1', dateFrom: '2026-12-01T00:00:00.000Z', dateTo: '2026-12-02', outputType: 'array' },
                handler: () => ({ data: { data: { rt1: { '2026-12-01': 3, '2026-12-02': 4 }, rt2: { '2026-12-01': 9 } } } })
            });
            await FindAvailability.receive(context);
            assert.strictEqual(context.requests[0].params['filter[date][gte]'], '2026-12-01');
            assert.deepStrictEqual(context.sent[0].data.result, [
                { room_type_id: 'rt1', date: '2026-12-01', availability: 3 },
                { room_type_id: 'rt1', date: '2026-12-02', availability: 4 }
            ]);
        });

        it('flattens restrictions into rows', async () => {

            const context = createContext({
                content: { propertyId: 'p1', dateFrom: '2026-12-01', dateTo: '2026-12-01', restrictions: ['rate', 'stop_sell'], outputType: 'first' },
                handler: () => ({ data: { data: { rp1: { '2026-12-01': { rate: '120.00', stop_sell: false } } } } })
            });
            await FindRatesAndRestrictions.receive(context);
            assert.strictEqual(context.requests[0].params['filter[restrictions]'], 'rate,stop_sell');
            assert.deepStrictEqual(context.sent[0].data, { rate_plan_id: 'rp1', date: '2026-12-01', rate: '120.00', stop_sell: false, index: 0, count: 1 });
        });

        it('sends notFound for an empty range', async () => {

            const context = createContext({
                content: { propertyId: 'p1', dateFrom: '2026-12-01', dateTo: '2026-12-01', outputType: 'array' },
                handler: () => ({ data: { data: {} } })
            });
            await FindAvailability.receive(context);
            assert.strictEqual(context.sent[0].port, 'notFound');
        });
    });

    describe('ARI updates', () => {

        it('sends only the values that are set and a date range', async () => {

            const context = createContext({
                content: { propertyId: 'p1', ratePlanId: 'rp1', dateFrom: '2026-12-01', dateTo: '2026-12-05', days: ['sa', 'su'], rate: '99.50', stopSell: 'false', closedToArrival: '' },
                handler: () => ({ data: { data: [{ id: 'task-1', type: 'task' }], meta: { message: 'Success' } } })
            });
            await UpdateRatesAndRestrictions.receive(context);
            assert.deepStrictEqual(context.requests[0].data, { values: [{
                property_id: 'p1', rate_plan_id: 'rp1', rate: '99.50', stop_sell: false,
                date_from: '2026-12-01', date_to: '2026-12-05', days: ['sa', 'su']
            }] });
            assert.strictEqual(context.sent[0].data.taskId, 'task-1');
        });

        it('fails when Channex drops the change with a warning', async () => {

            const context = createContext({
                content: { propertyId: 'p1', roomTypeId: 'rt1', dateFrom: '2026-12-01', availability: 5 },
                handler: () => ({ data: { data: [], meta: { message: 'Success', warnings: [{ date: '2026-12-01', warning: { availability: ['must be >= 0'] } }] } } })
            });
            await assert.rejects(() => UpdateAvailability.receive(context), /rejected the update/);
            assert.strictEqual(context.requests[0].data.values[0].date, '2026-12-01');
        });

        it('refuses an update without any value', async () => {

            const context = createContext({ content: { propertyId: 'p1', ratePlanId: 'rp1', dateFrom: '2026-12-01' } });
            await assert.rejects(() => UpdateRatesAndRestrictions.receive(context), /Set at least one/);
            assert.strictEqual(context.requests.length, 0);
        });
    });

    describe('CreateBooking', () => {

        it('prices every night of the stay', async () => {

            assert.deepStrictEqual(CreateBooking.stayDates('2026-12-30', '2027-01-02'), ['2026-12-30', '2026-12-31', '2027-01-01']);
            const context = createContext({
                content: {
                    propertyId: 'p1', roomTypeId: 'rt1', ratePlanId: 'rp1', arrivalDate: '2026-12-10', departureDate: '2026-12-12',
                    currency: 'GBP', pricePerNight: '120.00', adults: 2, customerName: 'Jane', customerSurname: 'Doe'
                },
                handler: () => ({ data: { data: { id: 'b1', type: 'booking', attributes: { id: 'b1', revision_id: 'r1', status: 'new' } } } })
            });
            await CreateBooking.receive(context);
            const booking = context.requests[0].data.booking;
            assert.strictEqual(booking.ota_name, 'Offline');
            assert.deepStrictEqual(booking.rooms[0].days, { '2026-12-10': '120.00', '2026-12-11': '120.00' });
            assert.deepStrictEqual(booking.rooms[0].occupancy, { adults: 2, children: 0, infants: 0 });
            assert.strictEqual(context.sent[0].data.revision_id, 'r1');
        });
    });

    describe('webhook registration', () => {

        it('registers an active webhook with payload and a secret header', async () => {

            const context = createContext({
                properties: { propertyId: 'p1', includeRateErrors: true },
                handler: () => ({ data: { data: { id: 'wh-1' } } })
            });
            await ChannelSyncError.start(context);
            const webhook = context.requests[0].data.webhook;
            assert.strictEqual(webhook.event_mask, 'sync_error;rate_error');
            assert.strictEqual(webhook.is_active, true);
            assert.strictEqual(webhook.send_data, true);
            assert.strictEqual(webhook.property_id, 'p1');
            assert.strictEqual(webhook.headers['x-appmixer-secret'], context.getState().secret);
            assert.strictEqual(context.getState().webhookId, 'wh-1');
        });
    });

    describe('NewBookingRevision', () => {

        const state = { secret: SECRET, webhookId: 'wh-1', startedAt: '2026-11-30T17:00:00.000Z', emitted: {} };

        it('rejects a delivery without the secret', async () => {

            const context = createContext({ state, properties: {}, webhook: bookingWebhook('r1', { secret: 'wrong' }) });
            await NewBookingRevision.receive(context);
            assert.strictEqual(context.responses[0].status, 403);
            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.requests.length, 0);
        });

        it('emits a revision once, then acknowledges it when automatic', async () => {

            const handler = options => (options.method === 'POST' ? { data: { meta: { message: 'Success' } } } : { data: { data: revisionResource('r1') } });
            const context = createContext({ state, properties: { acknowledge: 'automatically' }, webhook: bookingWebhook('r1'), handler });
            await NewBookingRevision.receive(context);
            assert.strictEqual(context.sent.length, 1);
            assert.strictEqual(context.sent[0].data.revision_id, 'r1');
            const ack = context.requests.find(request => request.method === 'POST');
            assert.ok(ack.url.endsWith('/booking_revisions/r1/ack'));
            assert.strictEqual(ack.afterSends, 1, 'ack only after the emit');

            // The same delivery again (Channex retry): no second emit, no second ack.
            await NewBookingRevision.receive(context);
            assert.strictEqual(context.sent.length, 1);
            assert.strictEqual(context.requests.filter(request => request.method === 'POST').length, 1);
        });

        it('never acknowledges when manual and filters by status', async () => {

            const handler = () => ({ data: { data: revisionResource('r2', { status: 'cancelled' }) } });
            const context = createContext({ state, properties: { revisionStatus: ['new'] }, webhook: bookingWebhook('r2', { event: 'booking_new' }), handler });
            await NewBookingRevision.receive(context);
            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.requests.filter(request => request.method === 'POST').length, 0);
        });

        it('answers 500 when emitting fails, so Channex retries', async () => {

            const context = createContext({ state, properties: {}, webhook: bookingWebhook('r3'), handler: () => ({ data: { data: revisionResource('r3') } }) });
            context.sendJson = async () => {
                throw new Error('boom');
            };
            await NewBookingRevision.receive(context);
            assert.strictEqual(context.responses[0].status, 500);
            assert.deepStrictEqual(context.getState().emitted, {});
        });

        // Channex writes inserted_at without a time zone (UTC).
        const ago = ms => new Date(Date.now() - ms).toISOString().replace('Z', '');
        const HOUR = 60 * 60 * 1000;
        const DAY = 24 * HOUR;

        it('reconciles missed revisions from the feed, newer than the start only', async () => {

            const feed = [
                revisionResource('r9', { insertedAt: ago(HOUR) }),
                revisionResource('r8', { insertedAt: ago(2 * HOUR) }),
                revisionResource('old', { insertedAt: ago(4 * HOUR) }),
                revisionResource('other', { propertyId: 'p2', insertedAt: ago(2 * HOUR) })
            ];
            const context = createContext({
                state: {
                    ...state,
                    startedAt: new Date(Date.now() - 3 * HOUR).toISOString(),
                    emitted: { r9: { at: Date.now(), acked: false } }
                },
                properties: { propertyId: 'p1' },
                handler: () => ({ data: { data: feed } })
            });
            await NewBookingRevision.tick(context);
            assert.deepStrictEqual(context.sent.map(item => item.data.id), ['r8']);
            assert.strictEqual(context.requests[0].params['order[inserted_at]'], 'desc');

            // Within 5 minutes the tick does nothing.
            await NewBookingRevision.tick(context);
            assert.strictEqual(context.requests.length, 1);
        });

        it('does not emit again an unacknowledged revision whose dedupe entry expired (Manually)', async () => {

            // Emitted 8 days ago, never acknowledged (Manually), its dedupe entry is pruned by now.
            const feed = [revisionResource('week-old', { insertedAt: ago(8 * DAY) }), revisionResource('fresh', { insertedAt: ago(HOUR) })];
            const context = createContext({
                state: { ...state, startedAt: new Date(Date.now() - 10 * DAY).toISOString(), emitted: {} },
                properties: { acknowledge: 'manually' },
                handler: () => ({ data: { data: feed } })
            });
            await NewBookingRevision.tick(context);
            assert.deepStrictEqual(context.sent.map(item => item.data.id), ['fresh']);
        });
    });

    describe('webhook trigger start', () => {

        it('registers no webhook when the start lookup fails, so nothing is left behind in Channex', async () => {

            const context = createContext({
                properties: { ignoreOwnChanges: true },
                handler: options => {
                    if (options.url.endsWith('/whoami')) {
                        const error = new Error('Request failed');
                        error.response = { status: 503, data: 'unavailable' };
                        throw error;
                    }
                    return { data: { data: { id: 'wh-1' } } };
                }
            });
            await assert.rejects(() => AriChanged.start(context));
            assert.strictEqual(context.requests.filter(request => request.method === 'POST').length, 0);
        });
    });

    describe('AriChanged', () => {

        it('ignores changes of the own API user', async () => {

            const webhook = {
                headers: { 'x-appmixer-secret': SECRET },
                data: { event: 'ari', property_id: 'p1', user_id: 'u1', timestamp: '2026-11-30T18:00:00Z', payload: [{ date: '2026-12-01', availability: 3 }] }
            };
            const own = createContext({ state: { secret: SECRET, userId: 'u1' }, properties: { ignoreOwnChanges: true }, webhook });
            await AriChanged.receive(own);
            assert.strictEqual(own.sent.length, 0);

            const other = createContext({ state: { secret: SECRET, userId: 'u2' }, properties: { ignoreOwnChanges: true }, webhook });
            await AriChanged.receive(other);
            assert.strictEqual(other.sent.length, 1);
            assert.deepStrictEqual(other.sent[0].data.changes, [{ date: '2026-12-01', availability: 3 }]);
        });
    });
});
