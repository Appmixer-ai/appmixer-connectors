'use strict';

const lib = require('../../lib');

// Webhook event type "complained": a recipient marked a message as spam (reported through a feedback loop).
module.exports = {

    async start(context) {

        const { domain } = context.properties;
        const state = await lib.registerWebhook(context, domain, ['complained']);
        return context.saveState(state);
    },

    async stop(context) {

        const state = await context.loadState();
        return lib.unregisterWebhook(context, state);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.receiveWebhook(context, eventData => eventData.event === 'complained');
        }
    },

    async test(context) {

        const event = await lib.fetchTestEvent(context, { event: 'complained' });
        if (!event) {
            throw new context.CancelError('No recent spam complaint in the domain to use as test data. It appears when a recipient marks a message as spam.');
        }
        return context.sendJson(event, 'out');
    }
};
