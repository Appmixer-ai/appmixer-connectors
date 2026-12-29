'use strict';

const lib = require('../../lib');

const PAYMENT_EVENT_TYPES = [
    'payment.created',
    'payment.redirected',
    'payment.authorization_requested',
    'payment.pending_approval',
    'payment.pending_completion',
    'payment.pending_capture',
    'payment.capture_requested',
    'payment.captured',
    'payment.rejected',
    'payment.rejected_capture',
    'payment.cancelled',
    'payment.refunded',
    'refund.refund_requested'
];

module.exports = {

    PAYMENT_EVENT_TYPES,

    async start(context) {

        return lib.startListener(context);
    },

    async stop(context) {

        return lib.stopListener(context);
    },

    async receive(context) {

        if (!context.messages.webhook) {
            return;
        }

        // Verified with the account's webhook secret before anything is emitted.
        const events = lib.verifyWebhook(context, context.messages.webhook.content.data);
        if (!events) {
            return;
        }

        for (const event of events) {
            if (!lib.matchesEventFilter(context, event, PAYMENT_EVENT_TYPES)) {
                continue;
            }
            if (await lib.isDuplicateEvent(context, event)) {
                continue;
            }
            await context.sendJson(mapPaymentEvent(event), 'out');
        }
    },

    async test(context) {

        // Worldline Direct has no API that lists past webhook events, and nothing may be made up.
        throw new context.CancelError(
            'Worldline Direct has no API to read past events. Start the flow and send an event: '
            + 'Send Test Webhook (with Include Test Events on), or a test payment.'
        );
    }
};

/**
 * The event as the trigger emits it: IDs, status, amount and references only. The event's
 * payment carries masked card and customer data, which stays out of the flow.
 */
function mapPaymentEvent(event) {

    const payment = event.payment || {};
    const refund = event.refund || {};
    const isRefund = !!event.refund;
    const statusOutput = (isRefund ? refund.statusOutput : payment.statusOutput) || {};
    const details = (isRefund ? refund.refundOutput : payment.paymentOutput) || {};
    const output = {
        eventId: event.id,
        type: event.type,
        created: event.created,
        merchantId: event.merchantId,
        objectType: isRefund ? 'refund' : (event.type === 'payment.test' ? 'test' : 'payment'),
        paymentId: isRefund ? refund.id : payment.id,
        status: isRefund ? refund.status : payment.status,
        statusCategory: statusOutput.statusCategory,
        statusCode: statusOutput.statusCode,
        merchantReference: details.references?.merchantReference || details.operationReferences?.merchantReference,
        amount: details.amountOfMoney?.amount,
        currencyCode: details.amountOfMoney?.currencyCode
    };
    Object.keys(output).forEach(key => output[key] === undefined && delete output[key]);
    return output;
}
