'use strict';

const lib = require('../../lib');

// POST /docs/{docId}/tables/{tableIdOrName}/rows/{rowIdOrName}/buttons/{columnIdOrName}
// https://coda.io/developers/apis/v1#operation/pushButton - answers 202 with a requestId.
module.exports = {

    async receive(context) {

        const { docId, tableId, rowId, columnId, waitForCompletion = true } = context.messages.in.content;

        if (!docId) {
            throw new context.CancelError('Doc is required!');
        }
        if (!tableId) {
            throw new context.CancelError('Table is required!');
        }
        if (!rowId) {
            throw new context.CancelError('Row ID is required!');
        }
        if (!columnId) {
            throw new context.CancelError('Button Column is required!');
        }

        const { data } = await lib.request(context, {
            method: 'POST',
            path: lib.rowPath(context, docId, tableId, rowId) + '/buttons/' + lib.segment(context, columnId, 'Button Column')
        });

        const status = waitForCompletion
            ? await lib.waitForMutation(context, data.requestId)
            : { completed: false };

        return context.sendJson({
            rowId: data.rowId,
            columnId: data.columnId,
            requestId: data.requestId,
            ...status
        }, 'out');
    }
};
