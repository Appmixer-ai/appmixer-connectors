'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        if (lib.isWaitContinuation(context)) {
            return lib.continueWaitForTask(context);
        }
        const { indexName, filters, waitForIndexing } = context.messages.in.content;

        if (!indexName) {
            throw new context.CancelError('Index Name is required!');
        }
        // The API refuses empty filters; an empty filter would also mean "every record".
        if (!filters || !String(filters).trim()) {
            throw new context.CancelError('Filters is required!');
        }

        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: lib.indexPath(indexName, '/deleteByQuery'),
            data: { filters }
        });

        // With Wait for Indexing, the output is sent once Algolia has published the deletion; a
        // deletion still pending after the inline wait is sent later by a continuation.
        const taskID = data && data.taskID;
        if (waitForIndexing && await lib.deferUntilPublished(context, { indexName, taskID, output: {} })) {
            return;
        }
        return context.sendJson({}, 'out');
    }
};
