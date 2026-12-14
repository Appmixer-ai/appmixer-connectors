'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        if (lib.isWaitContinuation(context)) {
            return lib.continueWaitForTask(context);
        }

        const { indexName, waitForIndexing } = context.messages.in.content;

        if (!indexName) {
            throw new context.CancelError('Index Name is required!');
        }

        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: lib.indexPath(indexName, '/clear')
        });

        return lib.sendAfterTask(context, {
            indexName,
            taskID: data.taskID,
            wait: waitForIndexing,
            output: { taskID: data.taskID, updatedAt: data.updatedAt, indexName }
        });
    }
};
