'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        if (lib.isWaitContinuation(context)) {
            return lib.continueWaitForTask(context);
        }

        const { indexName, record, waitForIndexing } = context.messages.in.content;

        if (!indexName) {
            throw new context.CancelError('Index Name is required!');
        }
        if (!record) {
            throw new context.CancelError('Record is required!');
        }
        const body = lib.parseJsonObject(context, record, 'Record');

        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: lib.indexPath(indexName),
            data: body
        });

        return lib.sendAfterTask(context, {
            indexName,
            taskID: data.taskID,
            wait: waitForIndexing,
            output: { objectID: data.objectID, taskID: data.taskID, createdAt: data.createdAt, indexName }
        });
    }
};
