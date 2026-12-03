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
        const id = lib.requireId(context, input.employeeId, 'Employee ID');

        const body = employeeBody(context, input);
        if (!Object.keys(body).length) {
            throw new context.CancelError('Fill in at least one field to update.');
        }

        // Unknown fields are ignored by BambooHR (200).
        await lib.request(context, { method: 'POST', path: `/api/v1/employees/${id}`, data: body });
        return context.sendJson({}, 'out');
    }
};
