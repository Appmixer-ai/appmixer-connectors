'use strict';

const lib = require('../../lib');

const ALL_EVENTS = ['message.read', 'message.clicked', 'message.sent'];
const DEFAULT_EVENTS = ['message.read', 'message.clicked'];
// The /messages status each event leaves behind, for test().
const STATUS_OF_EVENT = { 'message.read': 'opened', 'message.clicked': 'clicked', 'message.sent': 'sent' };

function selectedEvents(context) {

    const selected = context.properties.events
        ? lib.normalizeMultiselectInput(context.properties.events, context, 'Events')
        : [];
    const unknown = selected.filter(event => !ALL_EVENTS.includes(event));
    if (unknown.length) {
        throw new context.CancelError('Unsupported event: ' + unknown.join(', ') + '.');
    }
    return selected.length ? selected : DEFAULT_EVENTS;
}

module.exports = {

    async start(context) {

        return lib.registerWebhooks(context, selectedEvents(context));
    },

    async stop(context) {

        return lib.unregisterWebhooks(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            // Checks the token of the webhook URL before anything else (fails closed with 403).
            return lib.receiveMessageEvent(context, {
                events: selectedEvents(context),
                sequenceId: context.properties.sequenceId
            });
        }
    },

    // Flow Test Mode: the newest sequence email in a matching state, read-only, no state writes.
    async test(context) {

        const events = selectedEvents(context);
        const message = await lib.fetchLatestMessage(context, lib.compact({
            status: events.map(event => STATUS_OF_EVENT[event]).join(','),
            sequence_id: context.properties.sequenceId
        }));
        if (!message) {
            throw new context.CancelError('No opened or clicked sequence email to use as test data.');
        }
        const event = Object.keys(STATUS_OF_EVENT).find(key => STATUS_OF_EVENT[key] === message.status);
        return context.sendJson(lib.toMessageOutput(message, events.includes(event) ? event : events[0]), 'out');
    }
};
