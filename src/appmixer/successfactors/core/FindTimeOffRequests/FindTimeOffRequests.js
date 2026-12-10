'use strict';

const lib = require('../../lib');
const schemas = require('../../schemas.json');

// GET /odata/v2/EmployeeTime - time off requests (MDF entity, key externalCode). Needs Time Off.
const PAGE_SIZE = lib.MAX_PAGE_SIZE;

const ITEM_SCHEMA = schemas.timeOff;

const dayStart = (context, value, label) => {

    const day = lib.dateParam(context, value, label);
    return day ? lib.dateTimeLiteral(new Date(`${day}T00:00:00Z`)) : null;
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { userId, timeType, approvalStatus, startsFrom, startsTo, modifiedSince, filter, outputType } =
            context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Time Off Requests', value: 'result' });
        }

        const from = dayStart(context, startsFrom, 'Starts On or After');
        const to = dayStart(context, startsTo, 'Starts On or Before');
        const conditions = [
            userId ? `userId eq ${lib.quote(userId)}` : null,
            timeType ? `timeType eq ${lib.quote(timeType)}` : null,
            approvalStatus ? `approvalStatus eq ${lib.quote(approvalStatus)}` : null,
            from ? `startDate ge ${from}` : null,
            to ? `startDate le ${to}` : null,
            modifiedSince
                ? `lastModifiedDateTime ge ${lib.dateTimeOffsetLiteral(lib.toDate(context, modifiedSince, 'Modified Since'))}`
                : null,
            filter
        ];

        const records = await lib.queryEntity(context, 'EmployeeTime', {
            filter: lib.andFilters(...conditions),
            orderby: 'startDate desc',
            top: PAGE_SIZE
        });

        if (!records.length) {
            return context.sendJson({ filter: lib.andFilters(...conditions) || '' }, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: records.map(lib.cleanRecord) });
    }
};
