'use strict';

const lib = require('../../lib');

// The output contract of one entry of GET /api/v1/time_off/whos_out (the dynamic out port).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'type', 'name', 'start', 'end'],
    properties: {
        id: { type: 'integer', title: 'ID', example: 1348 },
        type: { type: 'string', title: 'Type', example: 'timeOff' },
        employeeId: { type: 'integer', title: 'Employee ID', example: 123 },
        name: { type: 'string', title: 'Name', example: 'Ava Nguyen' },
        start: { type: 'string', title: 'Start Date', example: '2026-12-21' },
        end: { type: 'string', title: 'End Date', example: '2026-12-23' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { start, end, entryType, ignoreCalendarFilter, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Entries', value: 'result' });
        }

        const { data } = await lib.request(context, {
            path: '/api/v1/time_off/whos_out',
            params: lib.compact({
                start: lib.toDate(context, start, 'Start Date'),
                end: lib.toDate(context, end, 'End Date'),
                filter: ignoreCalendarFilter === true || ignoreCalendarFilter === 'true' ? 'off' : undefined
            })
        });
        const entries = (Array.isArray(data) ? data : [])
            .filter(entry => !entryType || entryType === 'all' || entry.type === entryType)
            .map(lib.withoutNulls);

        if (entries.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: entries });
    }
};
