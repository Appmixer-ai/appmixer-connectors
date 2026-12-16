'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { employeeId, asOf } = context.messages.in.content;
        if (employeeId === undefined || employeeId === null || employeeId === '') {
            throw new context.CancelError('Employee ID is required!');
        }
        // The calculator does not accept 0 (the caller): it answers 404.
        const id = lib.requireId(context, employeeId, 'Employee ID');

        const { data } = await lib.request(context, {
            path: `/api/v1/employees/${id}/time_off/calculator`,
            params: lib.compact({ end: lib.toDate(context, asOf, 'As Of') })
        });
        const balances = (Array.isArray(data) ? data : []).map(lib.withoutNulls);
        return context.sendJson({ balances, count: balances.length }, 'out');
    }
};
