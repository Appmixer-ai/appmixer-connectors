'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { employeeId, table, rowFields } = context.messages.in.content;
        const id = lib.requireId(context, employeeId, 'Employee ID');
        const tableName = lib.requireTableName(context, table);
        const row = lib.parseFieldsObject(context, rowFields, 'Row Fields');
        if (!Object.keys(row).length) {
            throw new context.CancelError('Row Fields is required!');
        }

        // v1.1: the v1 table writes are deprecated. The answer has no body and no row ID.
        await lib.request(context, { method: 'POST', path: `/api/v1_1/employees/${id}/tables/${tableName}`, data: row });
        return context.sendJson({ employeeId: id, table: tableName }, 'out');
    }
};
