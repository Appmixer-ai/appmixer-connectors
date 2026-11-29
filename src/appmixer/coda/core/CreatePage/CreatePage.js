'use strict';

const lib = require('../../lib');

// POST /docs/{docId}/pages - https://coda.io/developers/apis/v1#operation/createPage
// Answers 202 with the page ID and a requestId; the page is created a few seconds later.
module.exports = {

    async receive(context) {

        const {
            docId, name, subtitle, parentPageId, contentFormat = 'markdown', content, waitForCompletion = true
        } = context.messages.in.content;

        if (!docId) {
            throw new context.CancelError('Doc is required!');
        }
        if (!name) {
            throw new context.CancelError('Name is required!');
        }

        const body = { name };
        if (subtitle) body.subtitle = subtitle;
        if (parentPageId) body.parentPageId = parentPageId;
        if (content) {
            body.pageContent = { type: 'canvas', canvasContent: { format: contentFormat || 'markdown', content } };
        }

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/docs/' + lib.segment(context, docId, 'Doc') + '/pages',
            data: body
        });

        const status = waitForCompletion
            ? await lib.waitForMutation(context, data.requestId)
            : { completed: false };

        return context.sendJson({ id: data.id, requestId: data.requestId, ...status }, 'out');
    }
};
