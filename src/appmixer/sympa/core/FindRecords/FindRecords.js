'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one record. Fields differ per interface and per tenant; the schema names only
// the two that Sympa's interfaces share. The whole records are in the output ("All items at once"
// gives them as one list).
const ITEM_SCHEMA = SCHEMAS.record;

const PAGE_SIZE = 200;

// GET /api/{any interface}?$filter=...&$orderby=...&$expand=...&at=...&$top=200
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { interfaceName, filter, orderBy, expand, at, since, until, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Records', value: 'result' });
        }

        if (!interfaceName) {
            throw new context.CancelError('Interface is required!');
        }
        const name = lib.requireInterface(context, interfaceName);
        const query = lib.buildFindQuery(context, { filter, orderBy, expand, at, since, until, top: PAGE_SIZE });

        const records = await lib.findRecords(context, name, query);
        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
