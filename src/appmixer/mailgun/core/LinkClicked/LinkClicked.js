'use strict';

const lib = require('../../lib');

// Webhook event type "clicked". Click tracking must be on for the domain (or the message).
module.exports = {

    async start(context) {

        const { domain } = context.properties;
        const state = await lib.registerWebhook(context, domain, ['clicked']);
        return context.saveState(state);
    },

    async stop(context) {

        const state = await context.loadState();
        return lib.unregisterWebhook(context, state);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.receiveWebhook(context, eventData => eventData.event === 'clicked');
        }
    },

    async test(context) {

        const event = await lib.fetchTestEvent(context, { event: 'clicked' });
        if (!event) {
            throw new context.CancelError('No recent click in the domain to use as test data. Turn on click tracking, send an email with a link and click it.');
        }
        return context.sendJson(event, 'out');
    }
};
