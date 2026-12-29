'use strict';

const lib = require('../../lib');

// PUT /docs/{docId}/tables/{tableIdOrName}/rows/{rowIdOrName} - https://coda.io/developers/apis/v1#operation/updateRow
// Answers 202 with a requestId; the write is applied a few seconds later.
module.exports = {

    async receive(context) {

        const {
            docId, tableId, rowId, cells, disableParsing, waitForCompletion = true
        } = context.messages.in.content;

        if (!docId) {
            throw new context.CancelError('Doc is required!');
        }
        if (!tableId) {
            throw new context.CancelError('Table is required!');
        }
        if (!rowId) {
            throw new context.CancelError('Row ID is required!');
        }
        if (!cells) {
            throw new context.CancelError('Cells is required!');
        }
        const rowCells = lib.toCells(context, cells);
        if (!rowCells.length) {
            throw new context.CancelError('Cells is required!');
        }

        const { data } = await lib.request(context, {
            method: 'PUT',
            path: lib.rowPath(context, docId, tableId, rowId),
            params: disableParsing ? { disableParsing: true } : undefined,
            data: { row: { cells: rowCells } }
        });

        const status = waitForCompletion
            ? await lib.waitForMutation(context, data.requestId)
            : { completed: false };

        return context.sendJson({ id: data.id || String(rowId), requestId: data.requestId, ...status }, 'out');
    }
};
