'use strict';

const lib = require('../../lib');

module.exports = {

    async start(context) {

        return lib.registerWebhook(context, 'Delivery');
    },

    async stop(context) {

        return lib.unregisterWebhook(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            // Checks the token of the webhook URL before anything else (fails closed with 403).
            return lib.receiveWebhookEvent(context, 'Delivery');
        }
    },

    // Flow Test Mode: the newest delivery among the five newest sent messages, shaped like the webhook. Read-only, no state writes.
    async test(context) {

        const search = await lib.request(context, {
            path: '/messages/outbound',
            params: lib.compact({ count: 5, offset: 0, status: 'sent', messagestream: context.properties.messageStream })
        });
        for (const message of search.Messages || []) {
            const details = await lib.request(context, {
                path: `/messages/outbound/${encodeURIComponent(message.MessageID)}/details`
            });
            const delivered = (details.MessageEvents || []).find(event => event.Type === 'Delivered');
            if (delivered) {
                return context.sendJson({
                    RecordType: 'Delivery',
                    MessageID: details.MessageID,
                    Recipient: delivered.Recipient,
                    DeliveredAt: delivered.ReceivedAt,
                    Details: (delivered.Details || {}).DeliveryMessage,
                    Tag: details.Tag,
                    MessageStream: details.MessageStream,
                    Metadata: details.Metadata || {}
                }, 'out');
            }
        }
        throw new context.CancelError('No delivered email among the newest sent messages of this stream to use as test data.');
    }
};
