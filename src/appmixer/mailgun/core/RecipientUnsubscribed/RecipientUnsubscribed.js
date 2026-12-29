'use strict';

const lib = require('../../lib');

// Webhook event type "unsubscribed": a recipient used the unsubscribe link of a message.
module.exports = {

    async start(context) {

        const { domain } = context.properties;
        const state = await lib.registerWebhook(context, domain, ['unsubscribed']);
        return context.saveState(state);
    },

    async stop(context) {

        const state = await context.loadState();
        return lib.unregisterWebhook(context, state);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.receiveWebhook(context, eventData => eventData.event === 'unsubscribed');
        }
    },

    async test(context) {

        const event = await lib.fetchTestEvent(context, { event: 'unsubscribed' });
        if (!event) {
            throw new context.CancelError('No recent unsubscribe in the domain to use as test data. It appears when a recipient uses the unsubscribe link of a message.');
        }
        return context.sendJson(event, 'out');
    }
};
