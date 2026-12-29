'use strict';

const lib = require('../../lib');

// document.created: a document was added to an employee. Emits the document metadata.
const EVENTS = ['document.created'];

module.exports = {

    async start(context) {

        return lib.startWebhookTrigger(context, EVENTS);
    },

    async stop(context) {

        return lib.stopWebhookTrigger(context);
    },

    async receive(context) {

        if (context.messages.webhook) {
            return lib.receiveWebhook(context, EVENTS, async (ctx, { ids, fields }) => {

                const document = await lib.findDocument(ctx, ids.ownerId, ids.documentId);
                return { ...(document || { id: ids.documentId, owner: { id: ids.ownerId } }), ...fields };
            });
        }
    },

    async test(context) {

        // Personio lists documents per employee only: take the documents of the first person as the
        // example. No company-wide listing exists to look further.
        const { items: persons } = await lib.getPage(context, '/v2/persons', { limit: 1 });
        const owner = persons[0];
        const { items } = owner
            ? await lib.getPage(context, '/v2/document-management/documents', { owner_id: owner.id, limit: 1 })
            : { items: [] };
        if (!items.length) {
            throw new context.CancelError('No documents found to show as an example. Upload a document to see the output.');
        }
        const document = lib.withoutMeta(items[0]);
        return context.sendJson(lib.compact({ ...document, eventName: 'document.created', occurredAt: document.created_at }), 'out');
    }
};
