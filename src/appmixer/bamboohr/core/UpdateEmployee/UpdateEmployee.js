'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const input = context.messages.in.content;
        const id = lib.requireId(context, input.employeeId, 'Employee ID');

        const body = lib.employeeBody(context, input);
        if (!Object.keys(body).length) {
            throw new context.CancelError('Fill in at least one field to update.');
        }

        // Unknown fields are ignored by BambooHR (200).
        await lib.request(context, { method: 'POST', path: `/api/v1/employees/${id}`, data: body });
        return context.sendJson({}, 'out');
    }
};
