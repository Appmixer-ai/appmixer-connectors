'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        if (lib.isWaitContinuation(context)) {
            return lib.continueWaitForTask(context);
        }

        const { indexName, settings, forwardToReplicas, waitForIndexing } = context.messages.in.content;

        if (!indexName) {
            throw new context.CancelError('Index Name is required!');
        }
        if (!settings) {
            throw new context.CancelError('Settings is required!');
        }
        const body = lib.parseJsonObject(context, settings, 'Settings');

        const { data } = await lib.apiRequest(context, {
            method: 'PUT',
            path: lib.indexPath(indexName, '/settings'),
            params: forwardToReplicas ? { forwardToReplicas: 'true' } : undefined,
            data: body
        });

        return lib.sendAfterTask(context, {
            indexName,
            taskID: data.taskID,
            wait: waitForIndexing,
            output: { taskID: data.taskID, updatedAt: data.updatedAt, indexName }
        });
    }
};
