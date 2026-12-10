'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one employee with the organisation history. Exported because the `out` port is dynamic.
const ITEM_SCHEMA = SCHEMAS.organisation;

// GET /api/{Organisation interface}?$filter=...&at=...&$expand=Organisation($filter=Approval eq 5)
// The placement history of employees, not a master list of organisation units.
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const input = context.messages.in.content;
        const { interfaceName, outputType } = input;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Organisation Assignments', value: 'result' });
        }

        if (!interfaceName) {
            throw new context.CancelError('Interface is required!');
        }
        const name = lib.requireInterface(context, interfaceName);
        const query = lib.historyQuery(context, input, { arrayName: 'Organisation' });

        const records = await lib.findRecords(context, name, query);
        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
