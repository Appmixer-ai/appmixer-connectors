'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { employeeId, fields } = context.messages.in.content;
        if (employeeId === undefined || employeeId === null || employeeId === '') {
            throw new context.CancelError('Employee ID is required!');
        }

        // 0 is the employee of the API key's user.
        const id = lib.requireId(context, employeeId, 'Employee ID');
        const fieldList = fields ? lib.normalizeMultiselectInput(fields, context, 'Fields') : [];

        const employee = await lib.getEmployee(context, id, fieldList);
        return context.sendJson(employee, 'out');
    }
};
