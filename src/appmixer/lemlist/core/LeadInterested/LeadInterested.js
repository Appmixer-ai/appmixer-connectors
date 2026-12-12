'use strict';

const lib = require('../../lib');

// "interested" is lemlist's lead-state group: marked interested by email, LinkedIn, call, API or by hand.
const WEBHOOK_TYPES = ['interested'];
// The activity types the webhook deliveries mirror; test() reads the newest of them.
const ACTIVITY_TYPES = [
    'emailsInterested',
    'linkedinInterested',
    'aircallInterested',
    'apiInterested',
    'manualInterested'
];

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
