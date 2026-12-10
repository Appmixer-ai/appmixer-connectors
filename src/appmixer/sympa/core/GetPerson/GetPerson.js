'use strict';

const lib = require('../../lib');

// Sympa has no read-by-key for interfaces; the documented way to get one employee is
// GET /api/{Person interface}?$filter=Employee_number eq '46042'.
module.exports = {

    async receive(context) {

        const { interfaceName, employeeNumber } = context.messages.in.content;

        const name = lib.requireInterface(context, interfaceName);
        if (employeeNumber === undefined || employeeNumber === null || String(employeeNumber).trim() === '') {
            throw new context.CancelError('Employee Number is required!');
        }

        const query = lib.buildFindQuery(context, { employeeNumber, top: 1 });
        const records = await lib.findRecords(context, name, query);
        if (!records.length) {
            throw new context.CancelError(`No person with employee number ${employeeNumber} in ${name}.`);
        }
        return context.sendJson(records[0], 'out');
    }
};
