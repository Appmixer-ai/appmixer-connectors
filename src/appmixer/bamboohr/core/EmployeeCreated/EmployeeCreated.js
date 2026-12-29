'use strict';

const lib = require('../../lib');

// Event-based webhook employee.created: https://documentation.bamboohr.com/docs/event-based-webhooks
// start() registers the webhook and keeps its ID and signing key; receive() verifies each call.
const EVENT = 'employee.created';

module.exports = {

    async start(context) {

        const { webhookId, privateKey } = await lib.registerWebhook(context, EVENT);
        return context.saveState({ webhookId, privateKey });
    },

    async stop(context) {

        const { webhookId } = await context.loadState() || {};
        await lib.unregisterWebhook(context, webhookId);
        return context.saveState({});
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.receiveEmployeeWebhook(context, EVENT);
        }
    },

    // Flow Test Mode: the newest real change of this kind, read-only.
    async test(context) {

        const example = await lib.latestEmployeeEventExample(context, EVENT);
        if (!example) {
            throw new Error('No employee change of this kind in the last 30 days to use as an example.');
        }
        return context.sendJson(example, 'out');
    }
};
