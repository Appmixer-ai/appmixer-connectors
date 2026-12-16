'use strict';

const lib = require('../../lib');

// POST /docs/{docId}/tables/{tableIdOrName}/rows - https://coda.io/developers/apis/v1#operation/upsertRows
// Inserts one row, or upserts it when keyColumns are given. Base tables only, not views. Answers 202 with a
// requestId (and addedRowIds for inserted rows); the write is applied a few seconds later.
module.exports = {

    async receive(context) {

        const {
            docId, tableId, cells, keyColumns, disableParsing, waitForCompletion = true
        } = context.messages.in.content;

        if (!docId) {
            throw new context.CancelError('Doc is required!');
        }
        if (!tableId) {
            throw new context.CancelError('Table is required!');
        }
        if (!cells) {
            throw new context.CancelError('Cells is required!');
        }
        const rowCells = lib.toCells(context, cells);
        if (!rowCells.length) {
            throw new context.CancelError('Cells is required!');
        }

        const body = { rows: [{ cells: rowCells }] };
        const keys = keyColumns ? lib.normalizeMultiselectInput(keyColumns, context, 'Key Columns') : [];
        if (keys.length) {
            body.keyColumns = keys;
        }

        const { data } = await lib.request(context, {
            method: 'POST',
            path: lib.rowsPath(context, docId, tableId),
            params: disableParsing ? { disableParsing: true } : undefined,
            data: body
        });

        const addedRowIds = Array.isArray(data.addedRowIds) ? data.addedRowIds : [];
        const status = waitForCompletion
            ? await lib.waitForMutation(context, data.requestId)
            : { completed: false };

        const output = { requestId: data.requestId, addedRowIds, ...status };
        if (addedRowIds.length) {
            output.rowId = addedRowIds[0];
        }
        return context.sendJson(output, 'out');
    }
};
