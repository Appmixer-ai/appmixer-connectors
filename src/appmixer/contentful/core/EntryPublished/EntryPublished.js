'use strict';

const lib = require('../../lib');

const TOPICS = ['Entry.publish'];

// Webhook trigger on a Contentful webhook definition (topic Entry.publish), filtered to the
// environment and optionally a content type. The trigger reads the entry back from the CMA and
// emits each published version once.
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
                dedupeKey: raw => 'publish-' + raw.sys.id + '-' + raw.sys.publishedVersion,
                transform: lib.toEntry
            });
        }
    },

    // Flow Test Mode: the newest matching entry, read the same way receive() reads it.
    async test(context) {

        const contentTypeId = context.properties.contentTypeId
            ? lib.requireId(context, context.properties.contentTypeId, 'Content Type')
            : undefined;
        const item = await lib.latestEntity(context, 'entries', lib.compact({ order: '-sys.updatedAt', 'sys.publishedAt[exists]': true, content_type: contentTypeId }));
        if (!item) {
            throw new context.CancelError('There is no published entry in this environment yet. Publish one and test again.');
        }
        return context.sendJson(lib.toEntry(item), 'out');
    }
};
