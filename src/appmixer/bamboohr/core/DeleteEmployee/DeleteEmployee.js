'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { employeeId } = context.messages.in.content;
        if (employeeId === undefined || employeeId === null || employeeId === '') {
            throw new context.CancelError('Employee ID is required!');
        }
        const id = lib.requireId(context, employeeId, 'Employee ID');

        await lib.request(context, { method: 'DELETE', path: `/api/v1/employees/${id}` });
        return context.sendJson({}, 'out');
    }
};
