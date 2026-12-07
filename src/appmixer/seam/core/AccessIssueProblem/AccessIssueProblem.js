'use strict';

const lib = require('../../lib');

// Every event that means a guest may not get in.
const EVENT_TYPES = [
    'access_method.delay_in_issuing',
    'access_method.failed_to_issue',
    'access_method.card_encoding_required',
    'access_grant.could_not_create_requested_access_methods',
    'access_grant.access_to_door_lost'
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
