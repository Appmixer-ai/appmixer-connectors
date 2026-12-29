'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one row. Exported because the `out` port is dynamic.
const ITEM_SCHEMA = SCHEMAS.row;

// GET /docs/{docId}/tables/{tableIdOrName}/rows - https://coda.io/developers/apis/v1#operation/listRows
// One page of up to 100 rows. The filter is the API's query parameter, <column>:<json value>.
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            docId, tableId, column, value, sortBy, visibleOnly, valueFormat, useColumnNames, outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Rows' });
        }

        if (!docId) {
            throw new context.CancelError('Doc is required!');
        }
        if (!tableId) {
            throw new context.CancelError('Table is required!');
        }
        const hasValue = value !== undefined && value !== null && value !== '';
        if (hasValue && !column) {
            throw new context.CancelError('Column is required when Value is set!');
        }

        const params = lib.rowReadParams({ valueFormat, useColumnNames });
        if (column) {
            params.query = lib.rowQuery(column, hasValue ? value : '');
        }
        if (sortBy) params.sortBy = sortBy;
        // sortBy=natural implies visible rows only; sending visibleOnly=false with it is a Bad Request.
        if (visibleOnly || sortBy === 'natural') params.visibleOnly = true;

        const { items } = await lib.listPage(context, lib.rowsPath(context, docId, tableId), params);

        if (!items.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: items });
    }
};
