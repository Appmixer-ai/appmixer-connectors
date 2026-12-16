'use strict';

const lib = require('../../lib');

/**
 * The request body of Create Employee and Update Employee: the named inputs over Additional Fields,
 * empty inputs left out.
 */
const employeeBody = (context, input) => {

    const additional = lib.parseFieldsObject(context, input.additionalFields, 'Additional Fields');
    return lib.compact({
        ...additional,
        firstName: input.firstName,
        lastName: input.lastName,
        workEmail: input.workEmail,
        jobTitle: input.jobTitle,
        department: input.department,
        division: input.division,
        location: input.location,
        hireDate: lib.toDate(context, input.hireDate, 'Hire Date'),
        mobilePhone: input.mobilePhone,
        workPhone: input.workPhone
    });
};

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
            data: employeeBody(context, input)
        });
        const id = lib.idFromCreated(response);
        if (!id) {
            throw new Error('BambooHR created the employee but returned no employee ID.');
        }

        // Read the employee back so the output is the same record Get Employee returns.
        const employee = await lib.getEmployee(context, id);
        return context.sendJson(employee, 'out');
    },

    employeeBody
};
