'use strict';

const lib = require('../../lib');

const TOPICS = ['Entry.create'];

// Webhook trigger on a Contentful webhook definition (topic Entry.create), filtered to the
// environment and optionally a content type. The call carries the entry; the trigger reads it back
// from the CMA, so the output is the same entry object as Get Entry returns.
module.exports = {

    async start(context) {

        const envId = lib.environmentId(context, context.properties.environmentId);
        const contentTypeId = context.properties.contentTypeId
            ? lib.requireId(context, context.properties.contentTypeId, 'Content Type')
            : undefined;
        const { webhookId, secret } = await lib.registerWebhook(context, { topics: TOPICS, envId, contentTypeId });
        return context.saveState({ webhookId, secret });
    },

    async stop(context) {

        const { webhookId } = await context.loadState() || {};
        return lib.unregisterWebhook(context, webhookId);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.handleWebhook(context, {
                kind: 'entries',
                // Contentful retries a call that failed or timed out.
                dedupeKey: raw => 'create-' + raw.sys.id,
                transform: lib.toEntry
            });
        }
    },

    // Flow Test Mode: the newest matching entry, read the same way receive() reads it.
    async test(context) {

        const contentTypeId = context.properties.contentTypeId
            ? lib.requireId(context, context.properties.contentTypeId, 'Content Type')
            : undefined;
        const item = await lib.latestEntity(context, 'entries', lib.compact({ order: '-sys.createdAt', content_type: contentTypeId }));
        if (!item) {
            throw new context.CancelError('There is no entry in this environment yet. Create one and test again.');
        }
        return context.sendJson(lib.toEntry(item), 'out');
    }
};
