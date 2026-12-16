'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { employeeId, table } = context.messages.in.content;
        if (employeeId === undefined || employeeId === null || employeeId === '') {
            throw new context.CancelError('Employee ID is required!');
        }
        if (table === undefined || table === null || table === '') {
            throw new context.CancelError('Table is required!');
        }
        const id = lib.requireId(context, employeeId, 'Employee ID');
        const tableName = lib.requireTableName(context, table);

        const { data } = await lib.request(context, { path: `/api/v1/employees/${id}/tables/${tableName}` });
        const rows = (Array.isArray(data) ? data : []).map(lib.withoutNulls);
        return context.sendJson({ rows, count: rows.length }, 'out');
    }
};
