'use strict';

const lib = require('../../lib');

// Since March 30, 2026 lemlist reports a contact unsubscribing as entityUnsubscribed (the whole
// contact) or variableUnsubscribed (one email address, phone number or LinkedIn profile).
const WEBHOOK_TYPES = ['entityUnsubscribed', 'variableUnsubscribed'];
// The activity types the webhook deliveries mirror; test() reads the newest of them.
const ACTIVITY_TYPES = ['entityUnsubscribed', 'variableUnsubscribed'];

const trigger = lib.webhookTrigger({ types: WEBHOOK_TYPES });

module.exports = {

    start: trigger.start,

    stop: trigger.stop,

    receive: trigger.receive,

    async test(context) {

        const activity = await lib.latestActivity(context, ACTIVITY_TYPES, context.properties.campaignId);
        if (!activity) {
            throw new context.CancelError('No matching activity in lemlist yet (' + ACTIVITY_TYPES.join(', ')
                + '). Run a campaign step that produces one, then test again.');
        }
        return context.sendJson(lib.toEvent(activity), 'out');
    }
};
