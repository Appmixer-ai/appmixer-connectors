'use strict';

const lib = require('../../lib');

module.exports = {

    async start(context) {

        return lib.registerWebhook(context, 'SpamComplaint', { IncludeContent: context.properties.includeContent === true });
    },

    async stop(context) {

        return lib.unregisterWebhook(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            // Checks the token of the webhook URL before anything else (fails closed with 403).
            return lib.receiveWebhookEvent(context, 'SpamComplaint');
        }
    },

    // Flow Test Mode: the newest spam complaint of the stream. Read-only, no state writes.
    async test(context) {

        const [complaint] = await lib.fetchLatestBounces(context, { type: 'SpamComplaint' });
        if (!complaint) {
            throw new context.CancelError('No spam complaint on this message stream to use as test data.');
        }
        return context.sendJson({ ...complaint, RecordType: 'SpamComplaint' }, 'out');
    }
};
