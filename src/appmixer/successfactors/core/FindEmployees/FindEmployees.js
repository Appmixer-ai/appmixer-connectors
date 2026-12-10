'use strict';

const lib = require('../../lib');
const schemas = require('../../schemas.json');

// GET /odata/v2/PerPerson?$expand=personalInfoNav,emailNav,employmentNav,employmentNav/jobInfoNav
// Needs Employee Central. Each person is flattened into one employee record (lib.mapEmployee).
// One page of 200: every person carries its expanded records, and 1000 of them would come close
// to the size limit of a flow message.
const PAGE_SIZE = 200;

const ITEM_SCHEMA = schemas.employee;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { firstName, lastName, email, modifiedSince, filter, asOfDate, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Employees', value: 'result' });
        }

        const conditions = [
            firstName ? `personalInfoNav/firstName eq ${lib.quote(firstName)}` : null,
            lastName ? `personalInfoNav/lastName eq ${lib.quote(lastName)}` : null,
            email ? `emailNav/emailAddress eq ${lib.quote(email)}` : null,
            modifiedSince
                ? `lastModifiedDateTime ge ${lib.dateTimeOffsetLiteral(lib.toDate(context, modifiedSince, 'Modified Since'))}`
                : null,
            filter
        ];

        const records = await lib.queryEntity(context, 'PerPerson', {
            filter: lib.andFilters(...conditions),
            expand: lib.EMPLOYEE_EXPAND,
            orderby: 'personIdExternal',
            top: PAGE_SIZE,
            ...lib.effectiveDating(context, { asOfDate })
        });

        if (!records.length) {
            return context.sendJson({ filter: lib.andFilters(...conditions) || '' }, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: records.map(lib.mapEmployee) });
    }
};
