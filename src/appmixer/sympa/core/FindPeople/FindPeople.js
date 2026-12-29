'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one person. Exported because the `out` port is dynamic.
const ITEM_SCHEMA = SCHEMAS.person;

// One page of a Person interface (Sympa returns every match unless $top is set).
const PAGE_SIZE = 500;

// GET /api/{Person interface}?$filter=...&$orderby=...&$top=500
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { interfaceName, activeOnly, modifiedSince, filter, orderBy, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'People', value: 'result' });
        }

        if (!interfaceName) {
            throw new context.CancelError('Interface is required!');
        }
        const name = lib.requireInterface(context, interfaceName);
        const query = lib.buildFindQuery(context, {
            clauses: [activeOnly === true || activeOnly === 'true' ? 'active eq true' : null],
            modifiedSince,
            filter,
            orderBy: orderBy || 'Employee_number',
            top: PAGE_SIZE
        });

        const records = await lib.findRecords(context, name, query);
        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
