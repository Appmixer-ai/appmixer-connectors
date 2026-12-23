'use strict';

const lib = require('../../lib');

// Webhook event types "permanent_fail" and "temporary_fail". Both arrive as the event "failed" with
// a severity of "permanent" or "temporary".
const EVENT_TYPES = {
    all: ['permanent_fail', 'temporary_fail'],
    permanent: ['permanent_fail'],
    temporary: ['temporary_fail']
};

const failureType = (context) => {

    const { failureType: type } = context.properties;
    return Object.prototype.hasOwnProperty.call(EVENT_TYPES, type) ? type : 'all';
};

module.exports = {

    async start(context) {

        const { domain } = context.properties;
        const state = await lib.registerWebhook(context, domain, EVENT_TYPES[failureType(context)]);
        return context.saveState(state);
    },

    async stop(context) {

        const state = await context.loadState();
        return lib.unregisterWebhook(context, state);
    },

    async receive(context) {

        if (context.messages.webhook) {
            const type = failureType(context);
            return lib.receiveWebhook(context, eventData => eventData.event === 'failed'
                && (type === 'all' || eventData.severity === type));
        }
    },

    async test(context) {

        const type = failureType(context);
        const filter = type === 'all' ? { event: 'failed' } : { event: 'failed', severity: type };
        const event = await lib.fetchTestEvent(context, filter);
        if (!event) {
            throw new context.CancelError('No recent failed email in the domain to use as test data. Send an email to an address that does not exist to produce one.');
        }
        return context.sendJson(event, 'out');
    }
};
