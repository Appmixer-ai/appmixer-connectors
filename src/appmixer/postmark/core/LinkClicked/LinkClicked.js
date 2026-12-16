'use strict';

const lib = require('../../lib');

module.exports = {

    async start(context) {

        return lib.registerWebhook(context, 'Click');
    },

    async stop(context) {

        return lib.unregisterWebhook(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            // Checks the token of the webhook URL before anything else (fails closed with 403).
            return lib.receiveWebhookEvent(context, 'Click');
        }
    },

    // Flow Test Mode: the newest link click of the stream. Read-only, no state writes.
    async test(context) {

        const data = await lib.request(context, {
            path: '/messages/outbound/clicks',
            params: lib.compact({ count: 1, offset: 0, messagestream: context.properties.messageStream })
        });
        const [click] = data.Clicks || [];
        if (!click) {
            throw new context.CancelError('No link click on this message stream to use as test data.');
        }
        return context.sendJson({ ...click, RecordType: 'Click' }, 'out');
    }
};
