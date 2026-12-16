'use strict';

const lib = require('../../lib');

const asString = value => (value === undefined || value === null ? undefined : String(value));

/**
 * The creation answer (integer IDs, more detail) in the shape of a request of Find Time Off
 * Requests, so both components emit the same item.
 */
const toRequestShape = (data) => {

    const status = data.status || {};
    const type = data.type || {};
    return lib.withoutNulls({
        id: asString(data.id),
        employeeId: asString(data.employeeId),
        name: data.name,
        start: data.start,
        end: data.end,
        created: data.created,
        status: lib.withoutNulls({
            status: status.status,
            lastChanged: status.lastChanged,
            lastChangedByUserId: asString(status.lastChangedByUserId)
        }),
        type: lib.withoutNulls({ id: asString(type.id), name: type.name, icon: type.icon }),
        amount: data.amount ? lib.withoutNulls(data.amount) : undefined,
        actions: data.actions,
        notes: data.notes && typeof data.notes === 'object' && !Array.isArray(data.notes)
            ? lib.withoutNulls(data.notes)
            : undefined,
        dates: data.dates
    });
};

module.exports = {

    async receive(context) {

        const {
            employeeId, timeOffTypeId, start, end, amount, status, employeeNote, managerNote
        } = context.messages.in.content;

        const id = lib.requireId(context, employeeId, 'Employee ID');
        const typeId = lib.requireId(context, timeOffTypeId, 'Time Off Type');
        const startDate = lib.toDate(context, start, 'Start Date');
        const endDate = lib.toDate(context, end, 'End Date');
        if (!startDate) {
            throw new context.CancelError('Start Date is required!');
        }
        if (!endDate) {
            throw new context.CancelError('End Date is required!');
        }

        const notes = [];
        if (employeeNote) {
            notes.push({ from: 'employee', note: employeeNote });
        }
        if (managerNote) {
            notes.push({ from: 'manager', note: managerNote });
        }
        const body = lib.compact({
            status: status || 'requested',
            start: startDate,
            end: endDate,
            timeOffTypeId: typeId,
            amount: amount === undefined || amount === null || amount === '' ? undefined : Number(amount),
            notes
        });

        const { data } = await lib.request(context, {
            method: 'PUT',
            path: `/api/v1/employees/${id}/time_off/request`,
            data: body
        });
        if (!data || typeof data !== 'object' || data.id === undefined) {
            throw new Error('BambooHR created the time off request but returned no request.');
        }
        return context.sendJson(toRequestShape(data), 'out');
    },

    toRequestShape
};
