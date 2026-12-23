'use strict';

const lib = require('../../lib');

// DELETE /docs/{docId}/tables/{tableIdOrName}/rows/{rowIdOrName} - https://coda.io/developers/apis/v1#operation/deleteRow
module.exports = {

    async receive(context) {

        const { docId, tableId, rowId } = context.messages.in.content;

        if (!docId) {
            throw new context.CancelError('Doc is required!');
        }
        if (!tableId) {
            throw new context.CancelError('Table is required!');
        }
        if (!rowId) {
            throw new context.CancelError('Row ID is required!');
        }

        await lib.request(context, { method: 'DELETE', path: lib.rowPath(context, docId, tableId, rowId) });
        return context.sendJson({}, 'out');
    }
};
