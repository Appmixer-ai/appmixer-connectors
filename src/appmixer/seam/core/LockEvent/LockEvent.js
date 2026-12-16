'use strict';

const lib = require('../../lib');

const ALL_EVENT_TYPES = [
    'lock.unlocked',
    'lock.locked',
    'lock.access_denied',
    'lock.door_opened',
    'lock.door_closed',
    'lock.jammed'
];

function eventTypes(context) {

    const selected = context.properties.eventTypes
        ? lib.normalizeMultiselectInput(context.properties.eventTypes, context, 'Events')
        : [];
    const unknown = selected.filter(type => !ALL_EVENT_TYPES.includes(type));
    if (unknown.length) {
        throw new context.CancelError('Unsupported lock event: ' + unknown.join(', ') + '.');
    }
    return selected.length ? selected : ALL_EVENT_TYPES;
}

// Seam webhooks have no device filter, so the device is matched here.
function matchesDevice(context) {

    const { deviceId } = context.properties;
    return event => !deviceId || event.device_id === deviceId;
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
            return lib.receiveWebhookEvent(context, {
                eventTypes: eventTypes(context),
                matches: matchesDevice(context)
            });
        }
    },

    // Flow Test Mode: the newest matching event of the last 7 days, read-only, no state writes.
    async test(context) {

        const filters = lib.compact({ device_id: context.properties.deviceId });
        const event = await lib.fetchLatestEvent(context, eventTypes(context), filters);
        if (!event) {
            throw new context.CancelError('No matching lock event in the last 7 days to use as test data.');
        }
        return context.sendJson(event, 'out');
    }
};
