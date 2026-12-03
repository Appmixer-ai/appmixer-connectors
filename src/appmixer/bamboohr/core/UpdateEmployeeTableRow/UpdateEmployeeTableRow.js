'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { employeeId, table, rowId, rowFields } = context.messages.in.content;
        const id = lib.requireId(context, employeeId, 'Employee ID');
        const tableName = lib.requireTableName(context, table);
        const row = lib.requireId(context, rowId, 'Row ID');
        const fields = lib.parseFieldsObject(context, rowFields, 'Row Fields');
        if (!Object.keys(fields).length) {
            throw new context.CancelError('Row Fields is required!');
        }

        await lib.request(context, {
            method: 'POST',
            path: `/api/v1_1/employees/${id}/tables/${tableName}/${row}`,
            data: fields
        });
        return context.sendJson({}, 'out');
    }
};
