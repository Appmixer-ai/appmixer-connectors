'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one table. Exported because the `out` port is dynamic.
const ITEM_SCHEMA = SCHEMAS.table;

// GET /docs/{docId}/tables - https://coda.io/developers/apis/v1#operation/listTables
// One page of up to 100 tables and views.
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { docId, tableTypes, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Tables' });
        }

        if (!docId) {
            throw new context.CancelError('Doc is required!');
        }

        const params = {};
        const types = tableTypes ? lib.normalizeMultiselectInput(tableTypes, context, 'Table Types') : [];
        if (types.length) {
            params.tableTypes = types.join(',');
        }

        const { items } = await lib.listPage(context, '/docs/' + lib.segment(context, docId, 'Doc') + '/tables', params);

        if (!items.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: items });
    }
};
