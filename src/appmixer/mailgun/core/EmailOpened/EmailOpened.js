'use strict';

const lib = require('../../lib');

// Webhook event type "opened". Open tracking must be on for the domain (or the message).
module.exports = {

    async start(context) {

        const { domain } = context.properties;
        const state = await lib.registerWebhook(context, domain, ['opened']);
        return context.saveState(state);
    },

    async stop(context) {

        const state = await context.loadState();
        return lib.unregisterWebhook(context, state);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.receiveWebhook(context, eventData => eventData.event === 'opened');
        }
    },

    async test(context) {

        const event = await lib.fetchTestEvent(context, { event: 'opened' });
        if (!event) {
            throw new context.CancelError('No recent open in the domain to use as test data. Turn on open tracking, send an HTML email and open it.');
        }
        return context.sendJson(event, 'out');
    }
};
