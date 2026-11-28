'use strict';

const lib = require('../../lib');

const TOPICS = ['Asset.publish'];

// Webhook trigger on a Contentful webhook definition (topic Asset.publish), filtered to the
// environment. The trigger reads the asset back from the CMA and emits each published version once.
module.exports = {

    async start(context) {

        const envId = lib.environmentId(context, context.properties.environmentId);
        const { webhookId, secret } = await lib.registerWebhook(context, { topics: TOPICS, envId });
        return context.saveState({ webhookId, secret });
    },

    async stop(context) {

        const { webhookId } = await context.loadState() || {};
        return lib.unregisterWebhook(context, webhookId);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.handleWebhook(context, {
                kind: 'assets',
                // Contentful retries a call that failed or timed out.
                dedupeKey: raw => 'publish-' + raw.sys.id + '-' + raw.sys.publishedVersion,
                transform: raw => lib.toAsset(raw)
            });
        }
    },

    // Flow Test Mode: the newest matching asset, read the same way receive() reads it.
    async test(context) {

        const item = await lib.latestEntity(context, 'assets', { order: '-sys.updatedAt', 'sys.publishedAt[exists]': true });
        if (!item) {
            throw new context.CancelError('There is no published asset in this environment yet. Publish one and test again.');
        }
        return context.sendJson(lib.toAsset(item), 'out');
    }
};
