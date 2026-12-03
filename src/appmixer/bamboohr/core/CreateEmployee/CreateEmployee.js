'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const input = context.messages.in.content;

        if (!input.firstName) {
            throw new context.CancelError('First Name is required!');
        }
        if (!input.lastName) {
            throw new context.CancelError('Last Name is required!');
        }

        // POST /api/v1/employees answers 201 with the new ID (body or Location header).
        const response = await lib.request(context, {
            method: 'POST',
            path: '/api/v1/employees',
            data: lib.employeeBody(context, input)
        });
        const id = lib.idFromCreated(response);
        if (!id) {
            throw new Error('BambooHR created the employee but returned no employee ID.');
        }

        // Read the employee back so the output is the same record Get Employee returns.
        const employee = await lib.getEmployee(context, id);
        return context.sendJson(employee, 'out');
    }
};
