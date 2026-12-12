'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        if (lib.isWaitContinuation(context)) {
            return lib.continueWaitForTask(context);
        }

        const { indexName, objectID, attributes, createIfNotExists, waitForIndexing } = context.messages.in.content;

        if (!indexName) {
            throw new context.CancelError('Index Name is required!');
        }
        if (!objectID) {
            throw new context.CancelError('Object ID is required!');
        }
        if (!attributes) {
            throw new context.CancelError('Attributes is required!');
        }
        const body = lib.parseJsonObject(context, attributes, 'Attributes');

        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: lib.indexPath(indexName, '/' + encodeURIComponent(objectID) + '/partial'),
            // The API creates a missing record unless told otherwise (createIfNotExists defaults to true).
            params: { createIfNotExists: createIfNotExists === false ? 'false' : 'true' },
            data: body
        });

        return lib.sendAfterTask(context, {
            indexName,
            taskID: data.taskID,
            wait: waitForIndexing,
            output: { objectID: data.objectID || objectID, taskID: data.taskID, updatedAt: data.updatedAt, indexName }
        });
    }
};
