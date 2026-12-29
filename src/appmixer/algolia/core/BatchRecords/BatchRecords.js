'use strict';

const lib = require('../../lib');

const ACTIONS = ['addObject', 'updateObject', 'partialUpdateObject', 'partialUpdateObjectNoCreate', 'deleteObject', 'delete', 'clear'];

module.exports = {

    async receive(context) {

        if (lib.isWaitContinuation(context)) {
            return lib.continueWaitForTask(context);
        }

        const { indexName, requests, waitForIndexing } = context.messages.in.content;

        if (!indexName) {
            throw new context.CancelError('Index Name is required!');
        }
        if (!requests) {
            throw new context.CancelError('Operations is required!');
        }
        const operations = lib.parseJsonInput(context, requests, 'Operations');
        if (!Array.isArray(operations) || operations.length === 0) {
            throw new context.CancelError('Operations must be a non-empty JSON array of {"action": ..., "body": {...}} objects.');
        }
        operations.forEach((operation, index) => {
            if (!operation || typeof operation !== 'object' || !ACTIONS.includes(operation.action)) {
                throw new context.CancelError('Operation ' + (index + 1) + ' needs an action, one of: ' + ACTIONS.join(', ') + '.');
            }
            if (!operation.body || typeof operation.body !== 'object' || Array.isArray(operation.body)) {
                throw new context.CancelError('Operation ' + (index + 1) + ' needs a body object.');
            }
        });

        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: lib.indexPath(indexName, '/batch'),
            data: { requests: operations.map(({ action, body }) => ({ action, body })) }
        });

        return lib.sendAfterTask(context, {
            indexName,
            taskID: data.taskID,
            wait: waitForIndexing,
            output: { taskID: data.taskID, objectIDs: data.objectIDs || [], indexName }
        });
    }
};
