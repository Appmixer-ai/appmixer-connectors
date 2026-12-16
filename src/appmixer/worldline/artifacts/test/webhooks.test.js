'use strict';

const assert = require('assert');
const crypto = require('crypto');
const sinon = require('sinon');
const testUtils = require('../../../../../test/utils.js');
const routes = require('../../routes');
const PaymentEvent = require('../../core/PaymentEvent/PaymentEvent');
const PaymentLinkEvent = require('../../core/PaymentLinkEvent/PaymentLinkEvent');

const WEBHOOK_KEY_ID = 'whk-1';
const WEBHOOK_SECRET = 'webhook-secret';

const sign = (body, secret = WEBHOOK_SECRET) => crypto.createHmac('sha256', secret).update(body).digest('base64');

const CAPTURED = JSON.stringify({
    apiVersion: 'v1',
    created: '2026-11-30T11:20:40.374+01:00',
    id: 'evt-1',
    merchantId: 'TESTPSPID',
    type: 'payment.captured',
    payment: {
        id: '3254564310_1',
        status: 'CAPTURED',
        statusOutput: { statusCategory: 'COMPLETED', statusCode: 9 },
        paymentOutput: {
            amountOfMoney: { amount: 15000, currencyCode: 'EUR' },
            references: { merchantReference: 'RES-1' },
            cardPaymentMethodSpecificOutput: { card: { cardNumber: '************4675' } }
        }
    }
}, null, 2);

function hapi() {

    const response = { code: sinon.stub().returnsThis() };
    return { response: sinon.stub().returns(response), result: response };
}

function triggerContext(data, { auth = {}, properties = {} } = {}) {

    const cache = {};
    const context = testUtils.createMockContext({
        auth: {
            environment: 'test',
            merchantId: 'TESTPSPID',
            apiKeyId: 'k',
            apiSecret: 's',
            webhookKeyId: WEBHOOK_KEY_ID,
            webhookSecret: WEBHOOK_SECRET,
            ...auth
        },
        properties,
        log: sinon.stub(),
        messages: { webhook: { content: { data } } }
    });
    context.staticCache = {
        get: sinon.stub().callsFake(key => cache[key]),
        set: sinon.stub().callsFake((key, value) => { cache[key] = value; })
    };
    return context;
}

const delivery = (rawBody, overrides = {}) => ({
    rawBody,
    signatures: [sign(rawBody)],
    keyIds: [WEBHOOK_KEY_ID],
    ...overrides
});

describe('worldline webhooks', function() {

    describe('plugin route', function() {

        it('forwards the raw body and signature headers to the listeners of that PSPID only', async function() {

            const context = testUtils.createMockContext({ log: sinon.stub() });
            const h = hapi();
            await routes.webhookHandler(context, {
                params: { merchantId: 'TESTPSPID' },
                payload: Buffer.from(CAPTURED),
                raw: { req: { rawHeaders: ['X-GCS-Signature', 'sig', 'X-GCS-KeyId', 'whk-1', 'retry-count', '0'] } }
            }, h);

            assert.strictEqual(context.triggerListeners.callCount, 1);
            assert.deepStrictEqual(context.triggerListeners.firstCall.args[0], {
                eventName: 'worldline:TESTPSPID',
                payload: { rawBody: CAPTURED, signatures: ['sig'], keyIds: ['whk-1'] }
            });
            assert.strictEqual(h.result.code.firstCall.args[0], 200);
        });

        it('keeps a repeated signature header as two values', async function() {

            const context = testUtils.createMockContext({ log: sinon.stub() });
            await routes.webhookHandler(context, {
                params: { merchantId: 'TESTPSPID' },
                payload: Buffer.from(CAPTURED),
                raw: { req: { rawHeaders: ['X-GCS-Signature', 'a', 'x-gcs-signature', 'b', 'X-GCS-KeyId', 'whk-1'] } }
            }, hapi());
            assert.deepStrictEqual(context.triggerListeners.firstCall.args[0].payload.signatures, ['a', 'b']);
        });

        it('delivers nothing for an invalid PSPID or an unsigned call', async function() {

            for (const req of [
                { params: { merchantId: 'x/../y' }, payload: Buffer.from(CAPTURED), headers: { 'x-gcs-signature': 's', 'x-gcs-keyid': 'k' } },
                { params: { merchantId: 'TESTPSPID' }, payload: Buffer.from(CAPTURED), headers: {} }
            ]) {
                const context = testUtils.createMockContext({ log: sinon.stub() });
                await routes.webhookHandler(context, req, hapi());
                assert.strictEqual(context.triggerListeners.callCount, 0);
            }
        });
    });

    describe('PaymentEvent', function() {

        it('registers for the PSPID of the account', async function() {

            const context = triggerContext();
            await PaymentEvent.start(context);
            assert.strictEqual(context.addListener.firstCall.args[0], 'worldline:TESTPSPID');
        });

        it('refuses to start without webhook credentials', async function() {

            const context = triggerContext(undefined, { auth: { webhookSecret: '' } });
            await assert.rejects(() => PaymentEvent.start(context), err => err.name === 'CancelError');
            assert.strictEqual(context.addListener.callCount, 0);
        });

        it('emits a verified event without card data', async function() {

            const context = triggerContext(delivery(CAPTURED));
            await PaymentEvent.receive(context);
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{
                eventId: 'evt-1',
                type: 'payment.captured',
                created: '2026-11-30T11:20:40.374+01:00',
                merchantId: 'TESTPSPID',
                objectType: 'payment',
                paymentId: '3254564310_1',
                status: 'CAPTURED',
                statusCategory: 'COMPLETED',
                statusCode: 9,
                merchantReference: 'RES-1',
                amount: 15000,
                currencyCode: 'EUR'
            }, 'out']);
        });

        const rejected = {
            'a wrong signature': delivery(CAPTURED, { signatures: [sign(CAPTURED, 'other-secret')] }),
            'a signature over a re-serialised body': delivery(CAPTURED, { signatures: [sign(JSON.stringify(JSON.parse(CAPTURED)))] }),
            'a repeated signature header': delivery(CAPTURED, { signatures: [sign(CAPTURED), sign(CAPTURED)] }),
            'a missing key ID header': delivery(CAPTURED, { keyIds: [] }),
            'another webhook key ID': delivery(CAPTURED, { keyIds: ['whk-2'] }),
            'an event of another PSPID': delivery(CAPTURED.replace('TESTPSPID', 'OTHERPSPID'))
        };
        for (const [name, data] of Object.entries(rejected)) {
            it(`emits nothing for ${name}`, async function() {

                const context = triggerContext(data);
                await PaymentEvent.receive(context);
                assert.strictEqual(context.sendJson.callCount, 0);
            });
        }

        it('emits nothing when the account has no webhook secret', async function() {

            const context = triggerContext(delivery(CAPTURED), { auth: { webhookSecret: undefined } });
            await PaymentEvent.receive(context);
            assert.strictEqual(context.sendJson.callCount, 0);
        });

        it('honours the event type filter', async function() {

            const context = triggerContext(delivery(CAPTURED), { properties: { eventTypes: 'payment.created,payment.cancelled' } });
            await PaymentEvent.receive(context);
            assert.strictEqual(context.sendJson.callCount, 0);
        });

        it('emits a duplicate delivery once', async function() {

            const context = triggerContext(delivery(CAPTURED));
            await PaymentEvent.receive(context);
            await PaymentEvent.receive(context);
            assert.strictEqual(context.sendJson.callCount, 1);
        });

        it('emits payment.test only with Include Test Events', async function() {

            const body = JSON.stringify({ id: 'evt-t', type: 'payment.test', merchantId: 'TESTPSPID', created: '2026-11-30T10:00:00Z' });
            const off = triggerContext(delivery(body));
            await PaymentEvent.receive(off);
            assert.strictEqual(off.sendJson.callCount, 0);

            const on = triggerContext(delivery(body), { properties: { includeTestEvents: true } });
            await PaymentEvent.receive(on);
            assert.strictEqual(on.sendJson.firstCall.args[0].type, 'payment.test');
            assert.strictEqual(on.sendJson.firstCall.args[0].objectType, 'test');
        });

        it('test() throws instead of making up an event', async function() {

            const context = triggerContext();
            await assert.rejects(() => PaymentEvent.test(context), err => err.name === 'CancelError');
            assert.strictEqual(context.sendJson.callCount, 0);
        });
    });

    describe('PaymentLinkEvent', function() {

        it('emits paymentlink events and ignores payment events', async function() {

            const body = JSON.stringify({
                id: 'evt-2',
                type: 'paymentlink.paid',
                merchantId: 'TESTPSPID',
                created: '2026-11-30T10:00:00Z',
                paymentLink: {
                    paymentLinkId: 'pl-1',
                    status: 'PAID',
                    paymentId: '3254564310',
                    paymentLinkOrder: { merchantReference: 'RES-1', amount: { amount: 5000, currencyCode: 'EUR' } }
                }
            });
            const context = triggerContext(delivery(body));
            await PaymentLinkEvent.receive(context);
            assert.deepStrictEqual(context.sendJson.firstCall.args[0], {
                eventId: 'evt-2',
                type: 'paymentlink.paid',
                created: '2026-11-30T10:00:00Z',
                merchantId: 'TESTPSPID',
                paymentLinkId: 'pl-1',
                status: 'PAID',
                paymentId: '3254564310',
                merchantReference: 'RES-1',
                amount: 5000,
                currencyCode: 'EUR'
            });

            const other = triggerContext(delivery(CAPTURED));
            await PaymentLinkEvent.receive(other);
            assert.strictEqual(other.sendJson.callCount, 0);
        });
    });
});
