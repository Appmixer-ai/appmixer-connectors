'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        if (lib.isWaitContinuation(context)) {
            return lib.continueWaitForTask(context);
        }

        const { indexName, objectID, record, waitForIndexing } = context.messages.in.content;

        if (!indexName) {
            throw new context.CancelError('Index Name is required!');
        }
        if (!objectID) {
            throw new context.CancelError('Object ID is required!');
        }
        if (!record) {
            throw new context.CancelError('Record is required!');
        }
        const body = lib.parseJsonObject(context, record, 'Record');

        const { data } = await lib.apiRequest(context, {
            method: 'PUT',
            path: lib.indexPath(indexName, '/' + encodeURIComponent(objectID)),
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
