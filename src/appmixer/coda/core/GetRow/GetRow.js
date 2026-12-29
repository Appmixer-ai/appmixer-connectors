'use strict';

const lib = require('../../lib');

// GET /docs/{docId}/tables/{tableIdOrName}/rows/{rowIdOrName} - https://coda.io/developers/apis/v1#operation/getRow
module.exports = {

    async receive(context) {

        const { docId, tableId, rowId, valueFormat, useColumnNames } = context.messages.in.content;

        if (!docId) {
            throw new context.CancelError('Doc is required!');
        }
        if (!tableId) {
            throw new context.CancelError('Table is required!');
        }
        if (!rowId) {
            throw new context.CancelError('Row ID is required!');
        }

        const { data } = await lib.request(context, {
            method: 'GET',
            path: lib.rowPath(context, docId, tableId, rowId),
            params: lib.rowReadParams({ valueFormat, useColumnNames })
        });
        return context.sendJson(data, 'out');
    }
};
