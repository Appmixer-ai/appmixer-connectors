'use strict';

const lib = require('../../lib');

// Webhook event type "delivered": the receiving server accepted the message.
module.exports = {

    async start(context) {

        const { domain } = context.properties;
        const state = await lib.registerWebhook(context, domain, ['delivered']);
        return context.saveState(state);
    },

    async stop(context) {

        const state = await context.loadState();
        return lib.unregisterWebhook(context, state);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.receiveWebhook(context, eventData => eventData.event === 'delivered');
        }
    },

    async test(context) {

        const event = await lib.fetchTestEvent(context, { event: 'delivered' });
        if (!event) {
            throw new context.CancelError('No recent delivered email in the domain to use as test data. Send an email from the domain to produce one.');
        }
        return context.sendJson(event, 'out');
    }
};
