'use strict';

const lib = require('../../lib');
const schemas = require('../../schemas.json');

// GET /odata/v2/FODepartment - effective-dated foundation object (key: externalCode, startDate).
const PAGE_SIZE = lib.MAX_PAGE_SIZE;

const ITEM_SCHEMA = schemas.department;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { name, status, parent, headOfUnit, filter, asOfDate, fromDate, toDate, outputType } =
            context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Departments', value: 'result' });
        }

        const conditions = [
            name ? `name eq ${lib.quote(name)}` : null,
            status ? `status eq ${lib.quote(status)}` : null,
            parent ? `parent eq ${lib.quote(parent)}` : null,
            headOfUnit ? `headOfUnit eq ${lib.quote(headOfUnit)}` : null,
            filter
        ];

        const records = await lib.queryEntity(context, 'FODepartment', {
            filter: lib.andFilters(...conditions),
            orderby: 'externalCode asc',
            top: PAGE_SIZE,
            ...lib.effectiveDating(context, { asOfDate, fromDate, toDate })
        });

        if (!records.length) {
            return context.sendJson({ filter: lib.andFilters(...conditions) || '' }, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: records.map(lib.cleanRecord) });
    }
};
