'use strict';

const lib = require('../../lib');

module.exports = {

    async start(context) {

        return lib.registerWebhook(context, 'Open', { PostFirstOpenOnly: context.properties.postFirstOpenOnly === true });
    },

    async stop(context) {

        return lib.unregisterWebhook(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            // Checks the token of the webhook URL before anything else (fails closed with 403).
            return lib.receiveWebhookEvent(context, 'Open');
        }
    },

    // Flow Test Mode: the newest open of the stream. Read-only, no state writes.
    async test(context) {

        const data = await lib.request(context, {
            path: '/messages/outbound/opens',
            params: lib.compact({ count: 1, offset: 0, messagestream: context.properties.messageStream })
        });
        const [open] = data.Opens || [];
        if (!open) {
            throw new context.CancelError('No email open on this message stream to use as test data.');
        }
        return context.sendJson({ ...open, RecordType: 'Open' }, 'out');
    }
};
