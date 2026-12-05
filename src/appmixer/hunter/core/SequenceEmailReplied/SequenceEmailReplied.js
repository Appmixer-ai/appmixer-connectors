'use strict';

const lib = require('../../lib');

const EVENTS = ['message.replied'];

module.exports = {

    async start(context) {

        return lib.registerWebhooks(context, EVENTS);
    },

    async stop(context) {

        return lib.unregisterWebhooks(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            // Checks the token of the webhook URL before anything else (fails closed with 403).
            return lib.receiveMessageEvent(context, { events: EVENTS, sequenceId: context.properties.sequenceId });
        }
    },

    // Flow Test Mode: the newest replied email of the sequence(s), read-only, no state writes.
    async test(context) {

        const message = await lib.fetchLatestMessage(context, lib.compact({
            replied: true,
            sequence_id: context.properties.sequenceId
        }));
        if (!message) {
            throw new context.CancelError('No replied sequence email to use as test data.');
        }
        return context.sendJson(lib.toMessageOutput(message, 'message.replied'), 'out');
    }
};
