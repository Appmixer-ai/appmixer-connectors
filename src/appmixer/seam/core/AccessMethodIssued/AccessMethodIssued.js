'use strict';

const lib = require('../../lib');

// Issued covers a new credential; reissued covers one Seam programmed again after Update Access Grant.
const EVENT_TYPES = [
    'access_method.issued',
    'access_method.reissued'
];

module.exports = {

    async start(context) {

        return lib.registerWebhook(context, EVENT_TYPES);
    },

    async stop(context) {

        return lib.unregisterWebhook(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            // Checks the token of the webhook URL before anything else (fails closed with 403).
            return lib.receiveWebhookEvent(context, { eventTypes: EVENT_TYPES });
        }
    },

    // Flow Test Mode: the newest matching event of the last 7 days, read-only, no state writes.
    async test(context) {

        const event = await lib.fetchLatestEvent(context, EVENT_TYPES);
        if (!event) {
            throw new context.CancelError('No such Seam event in the last 7 days to use as test data.');
        }
        return context.sendJson(event, 'out');
    }
};
