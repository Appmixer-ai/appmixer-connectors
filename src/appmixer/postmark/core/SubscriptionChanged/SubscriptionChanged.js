'use strict';

const lib = require('../../lib');

module.exports = {

    async start(context) {

        return lib.registerWebhook(context, 'SubscriptionChange');
    },

    async stop(context) {

        return lib.unregisterWebhook(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            // Checks the token of the webhook URL before anything else (fails closed with 403).
            return lib.receiveWebhookEvent(context, 'SubscriptionChange');
        }
    },

    // Flow Test Mode: the newest suppression of the last 30 days, shaped like the webhook. Read-only, no state writes.
    async test(context) {

        const stream = context.properties.messageStream || 'outbound';
        const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        const data = await lib.request(context, {
            path: `/message-streams/${encodeURIComponent(stream)}/suppressions/dump`,
            params: { fromdate: lib.toPostmarkDate(context, since, 'From Date').slice(0, 10) }
        });
        const newest = (data.Suppressions || [])
            .slice()
            .sort((a, b) => new Date(b.CreatedAt) - new Date(a.CreatedAt))[0];
        if (!newest) {
            throw new context.CancelError('No suppression on this message stream in the last 30 days to use as test data.');
        }
        return context.sendJson({
            RecordType: 'SubscriptionChange',
            Recipient: newest.EmailAddress,
            ChangedAt: newest.CreatedAt,
            SuppressSending: true,
            SuppressionReason: newest.SuppressionReason,
            Origin: newest.Origin,
            MessageStream: stream
        }, 'out');
    }
};
