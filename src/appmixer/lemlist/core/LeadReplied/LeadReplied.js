'use strict';

const lib = require('../../lib');

// "warmed" is lemlist's lead-state group for a reply on any channel.
const WEBHOOK_TYPES = ['warmed'];
// The activity types the webhook deliveries mirror; test() reads the newest of them.
const ACTIVITY_TYPES = ['emailsReplied', 'linkedinReplied', 'whatsappReplied', 'smsReplied'];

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
