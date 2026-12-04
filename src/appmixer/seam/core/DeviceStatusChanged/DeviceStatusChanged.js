'use strict';

const lib = require('../../lib');

const ALL_EVENT_TYPES = [
    'device.disconnected',
    'device.connected',
    'device.low_battery',
    'device.removed',
    'connected_account.disconnected'
];

function eventTypes(context) {

    const selected = context.properties.eventTypes
        ? lib.normalizeMultiselectInput(context.properties.eventTypes, context, 'Events')
        : [];
    const unknown = selected.filter(type => !ALL_EVENT_TYPES.includes(type));
    if (unknown.length) {
        throw new context.CancelError('Unsupported device event: ' + unknown.join(', ') + '.');
    }
    return selected.length ? selected : ALL_EVENT_TYPES;
}

module.exports = {

    async start(context) {

        return lib.registerWebhook(context, eventTypes(context));
    },

    async stop(context) {

        return lib.unregisterWebhook(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            // Checks the token of the webhook URL before anything else (fails closed with 403).
            return lib.receiveWebhookEvent(context, { eventTypes: eventTypes(context) });
        }
    },

    // Flow Test Mode: the newest matching event of the last 7 days, read-only, no state writes.
    async test(context) {

        const event = await lib.fetchLatestEvent(context, eventTypes(context));
        if (!event) {
            throw new context.CancelError('No matching device event in the last 7 days to use as test data.');
        }
        return context.sendJson(event, 'out');
    }
};
