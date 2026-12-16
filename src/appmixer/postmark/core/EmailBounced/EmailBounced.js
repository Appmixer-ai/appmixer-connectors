'use strict';

const lib = require('../../lib');

module.exports = {

    async start(context) {

        return lib.registerWebhook(context, 'Bounce', { IncludeContent: context.properties.includeContent === true });
    },

    async stop(context) {

        return lib.unregisterWebhook(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            // Checks the token of the webhook URL before anything else (fails closed with 403).
            return lib.receiveWebhookEvent(context, 'Bounce');
        }
    },

    // Flow Test Mode: the newest bounce of the stream. Read-only, no state writes.
    async test(context) {

        // Spam complaints and manual deactivations are listed with the bounces but are not bounce events.
        const bounces = await lib.fetchLatestBounces(context);
        const bounce = bounces.find(item => !['SpamComplaint', 'ManuallyDeactivated'].includes(item.Type));
        if (!bounce) {
            throw new context.CancelError('No bounce on this message stream to use as test data.');
        }
        return context.sendJson({ ...bounce, RecordType: 'Bounce' }, 'out');
    }
};
