'use strict';

const lib = require('../../lib');

// POST /docs - https://coda.io/developers/apis/v1#operation/createDoc
// Answers 201 with the doc and a requestId; the doc is set up asynchronously.
module.exports = {

    async receive(context) {

        const { title, folderId, sourceDoc, timezone, waitForCompletion = true } = context.messages.in.content;

        if (!title) {
            throw new context.CancelError('Title is required!');
        }

        const body = { title };
        if (folderId) body.folderId = folderId;
        if (sourceDoc) body.sourceDoc = sourceDoc;
        if (timezone) body.timezone = timezone;

        const { data } = await lib.request(context, { method: 'POST', path: '/docs', data: body });
        const status = waitForCompletion
            ? await lib.waitForMutation(context, data.requestId)
            : { completed: false };

        return context.sendJson({ ...data, ...status }, 'out');
    }
};
