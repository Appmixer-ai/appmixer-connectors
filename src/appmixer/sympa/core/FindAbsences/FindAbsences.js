'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one employee with the absences. Exported because the `out` port is dynamic.
// The fields of an absence row are tenant-specific and not documented (the published sample has
// empty arrays), so the rows are passed through as Sympa returns them.
const ITEM_SCHEMA = SCHEMAS.absences;

// GET /api/{Absences interface}?since=...&until=... (AbsencesFI, AbsencesUK, ... on multinational tenants)
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const input = context.messages.in.content;
        const { interfaceName, outputType } = input;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Absences', value: 'result' });
        }

        if (!interfaceName) {
            throw new context.CancelError('Interface is required!');
        }
        const name = lib.requireInterface(context, interfaceName);
        const query = lib.historyQuery(context, input, { arrayName: 'Absences' });

        const records = await lib.findRecords(context, name, query);
        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
