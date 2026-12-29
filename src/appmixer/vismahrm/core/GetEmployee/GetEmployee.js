'use strict';

const lib = require('../../lib');

const getEmployee = async (context, employeeId, label) => {

    try {
        const { data } = await lib.request(context, {
            path: '/employees/' + employeeId,
            params: { embed: '(positions)' }
        });
        return data;
    } catch (err) {
        if (err.status === 404) {
            throw new context.CancelError(label + ' not found: ' + decodeURIComponent(employeeId));
        }
        throw err;
    }
};

module.exports = {

    async receive(context) {

        const { employeeId, includeManager = true } = context.messages.in.content;
        const id = lib.requireId(context, employeeId, 'Employee ID');

        const day = lib.today();
        const record = lib.toEmployeeRecord(await getEmployee(context, id, 'Employee'), day);

        const withManager = !(includeManager === false || includeManager === 'false');
        if (withManager && record.managerId) {
            try {
                const manager = lib.toEmployeeRecord(
                    await getEmployee(context, encodeURIComponent(record.managerId), 'Manager'), day);
                record.manager = lib.compact({
                    id: manager.id,
                    number: manager.number,
                    firstName: manager.firstName,
                    lastName: manager.lastName,
                    email: manager.email,
                    typeOfWork: manager.typeOfWork
                });
            } catch (err) {
                // A manager who no longer exists must not fail the employee: output the ID only.
                if (!(err instanceof context.CancelError) || !/not found/.test(err.message)) {
                    throw err;
                }
                record.manager = { id: record.managerId };
            }
        }

        return context.sendJson(record, 'out');
    }
};
