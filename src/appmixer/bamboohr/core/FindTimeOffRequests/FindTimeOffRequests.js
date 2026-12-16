'use strict';

const lib = require('../../lib');

// The output contract of one request of GET /api/v1/time_off/requests (the dynamic out port).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'employeeId', 'start', 'end', 'status', 'type'],
    properties: {
        id: { type: 'string', title: 'Request ID', example: '1348' },
        employeeId: { type: 'string', title: 'Employee ID', example: '123' },
        name: { type: 'string', title: 'Employee Name', example: 'Ava Nguyen' },
        start: { type: 'string', title: 'Start Date', example: '2026-12-21' },
        end: { type: 'string', title: 'End Date', example: '2026-12-23' },
        created: { type: 'string', title: 'Created Date', example: '2026-12-02' },
        updated: { type: 'string', title: 'Updated', example: '2026-12-02T09:15:00Z' },
        status: {
            type: 'object',
            title: 'Status',
            required: ['status'],
            properties: {
                status: { type: 'string', title: 'Status.Status', example: 'requested' },
                lastChanged: { type: 'string', title: 'Status.Last Changed', example: '2026-12-02' },
                lastChangedByUserId: { type: 'string', title: 'Status.Last Changed By User ID', example: '2369' }
            }
        },
        type: {
            type: 'object',
            title: 'Type',
            required: ['id', 'name'],
            properties: {
                id: { type: 'string', title: 'Type.ID', example: '78' },
                name: { type: 'string', title: 'Type.Name', example: 'Vacation' },
                icon: { type: 'string', title: 'Type.Icon', example: 'palm-trees' }
            }
        },
        amount: {
            type: 'object',
            title: 'Amount',
            properties: {
                unit: { type: 'string', title: 'Amount.Unit', example: 'days' },
                amount: { type: 'number', title: 'Amount.Amount', example: 3 }
            }
        },
        notes: {
            type: 'object',
            title: 'Notes',
            properties: {
                employee: { type: 'string', title: 'Notes.Employee', example: 'Family trip.' },
                manager: { type: 'string', title: 'Notes.Manager', example: 'Enjoy!' }
            }
        },
        dates: { type: 'object', title: 'Dates', example: { '2026-12-21': '1', '2026-12-22': '1', '2026-12-23': '1' } }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            start, end, updatedSince, statuses, employeeId, timeOffTypeIds, action, outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Time Off Requests',
                value: 'result'
            });
        }

        const startDate = lib.toDate(context, start, 'Start Date');
        const endDate = lib.toDate(context, end, 'End Date');
        if (!updatedSince && !(startDate && endDate)) {
            throw new context.CancelError('Set Start Date and End Date, or Updated Since.');
        }
        if ((startDate && !endDate) || (!startDate && endDate)) {
            throw new context.CancelError('Start Date and End Date go together: set both or neither.');
        }
        let since;
        if (updatedSince) {
            const date = new Date(updatedSince);
            if (isNaN(date.getTime())) {
                throw new context.CancelError(`Updated Since is not a valid date: ${updatedSince}`);
            }
            since = lib.toIsoSeconds(date);
        }

        const requests = await lib.listTimeOffRequests(context, {
            start: startDate,
            end: endDate,
            updatedSince: since,
            status: statuses ? lib.normalizeMultiselectInput(statuses, context, 'Statuses').join(',') : undefined,
            employeeId: employeeId ? lib.requireId(context, employeeId, 'Employee ID') : undefined,
            type: timeOffTypeIds ? lib.normalizeMultiselectInput(timeOffTypeIds, context, 'Time Off Types').join(',') : undefined,
            action: action || 'view'
        });
        const records = requests.map(lib.mapTimeOffRequest);

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
