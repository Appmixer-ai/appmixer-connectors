'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one employee with the employment history. Exported because the `out` port is dynamic.
const ITEM_SCHEMA = SCHEMAS.employment;

// GET /api/{Employment interface}?$filter=...&at=...&$expand=Employment_changes($filter=Approval eq 5)
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const input = context.messages.in.content;
        const { interfaceName, outputType } = input;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Employments', value: 'result' });
        }

        if (!interfaceName) {
            throw new context.CancelError('Interface is required!');
        }
        const name = lib.requireInterface(context, interfaceName);
        const query = lib.historyQuery(context, input, { arrayName: 'Employment_changes' });

        const records = await lib.findRecords(context, name, query);
        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
