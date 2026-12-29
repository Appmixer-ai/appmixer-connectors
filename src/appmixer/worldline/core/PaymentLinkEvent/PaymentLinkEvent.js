'use strict';

const lib = require('../../lib');

const PAYMENT_LINK_EVENT_TYPES = [
    'paymentlink.created',
    'paymentlink.clicked',
    'paymentlink.paid',
    'paymentlink.cancelled',
    'paymentlink.expired',
    'paymentlink.payment.rejected',
    'paymentlink.payment.cancelled'
];

module.exports = {

    PAYMENT_LINK_EVENT_TYPES,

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
            if (!lib.matchesEventFilter(context, event, PAYMENT_LINK_EVENT_TYPES)) {
                continue;
            }
            if (await lib.isDuplicateEvent(context, event)) {
                continue;
            }
            await context.sendJson(mapPaymentLinkEvent(event), 'out');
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
 * The event as the trigger emits it.
 */
function mapPaymentLinkEvent(event) {

    const link = event.paymentLink || {};
    const order = link.paymentLinkOrder || {};
    const output = {
        eventId: event.id,
        type: event.type,
        created: event.created,
        merchantId: event.merchantId,
        paymentLinkId: link.paymentLinkId,
        status: link.status,
        paymentId: link.paymentId,
        merchantReference: order.merchantReference,
        amount: order.amount?.amount,
        currencyCode: order.amount?.currencyCode
    };
    Object.keys(output).forEach(key => output[key] === undefined && delete output[key]);
    return output;
}
