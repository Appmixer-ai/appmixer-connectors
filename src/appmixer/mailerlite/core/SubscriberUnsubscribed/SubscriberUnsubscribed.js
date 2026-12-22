'use strict';

const lib = require('../../lib');

const EVENT = 'subscriber.unsubscribed';

module.exports = {

    async start(context) {

        const { webhookId, secret } = await lib.registerWebhook(context, EVENT);
        return context.saveState({ webhookId, secret });
    },

    async stop(context) {

        const { webhookId } = await context.loadState() || {};
        return lib.unregisterWebhook(context, webhookId);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.receiveWebhook(context, EVENT);
        }
    },

    // Flow Test Mode: the newest unsubscribed subscriber of the account, in the shape the webhook emits.
    async test(context) {

        const example = await lib.fetchLatestExample(context, EVENT);
        if (!example) {
            throw new context.CancelError('There is no unsubscribed subscriber in this MailerLite account yet. '
                + 'Make the event happen in MailerLite once and test again.');
        }
        return context.sendJson(example, 'out');
    }
};
