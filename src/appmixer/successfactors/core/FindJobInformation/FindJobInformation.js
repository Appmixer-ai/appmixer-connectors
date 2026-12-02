'use strict';

const lib = require('../../lib');
const schemas = require('../../schemas.json');

// GET /odata/v2/EmpJob - effective-dated job information (key: userId, startDate, seqNumber).
// Without asOfDate/fromDate/toDate SAP returns only the slice effective today. All fields are
// returned (the job information data model differs per tenant); the schema lists the core ones.
const PAGE_SIZE = lib.MAX_PAGE_SIZE;

const ITEM_SCHEMA = schemas.jobInfo;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            userId,
            department,
            company,
            location,
            managerId,
            modifiedSince,
            filter,
            asOfDate,
            fromDate,
            toDate,
            outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Job Information', value: 'result' });
        }

        const conditions = [
            userId ? `userId eq ${lib.quote(userId)}` : null,
            department ? `department eq ${lib.quote(department)}` : null,
            company ? `company eq ${lib.quote(company)}` : null,
            location ? `location eq ${lib.quote(location)}` : null,
            managerId ? `managerId eq ${lib.quote(managerId)}` : null,
            modifiedSince
                ? `lastModifiedDateTime ge ${lib.dateTimeOffsetLiteral(lib.toDate(context, modifiedSince, 'Modified Since'))}`
                : null,
            filter
        ];

        const records = await lib.queryEntity(context, 'EmpJob', {
            filter: lib.andFilters(...conditions),
            orderby: 'userId asc,startDate desc',
            top: PAGE_SIZE,
            ...lib.effectiveDating(context, { asOfDate, fromDate, toDate })
        });

        if (!records.length) {
            return context.sendJson({ filter: lib.andFilters(...conditions) || '' }, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: records.map(lib.cleanRecord) });
    }
};
