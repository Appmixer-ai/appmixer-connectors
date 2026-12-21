'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { employeeId, positionId } = context.messages.in.content;
        if (lib.isEmpty(employeeId)) {
            throw new context.CancelError('Employee ID is required!');
        }
        if (lib.isEmpty(positionId)) {
            throw new context.CancelError('Position ID is required!');
        }
        const employee = lib.requireId(context, employeeId, 'Employee ID');
        const position = lib.requireId(context, positionId, 'Position ID');

        const record = await lib.getPositionOutput(context, decodeURIComponent(employee), decodeURIComponent(position));
        return context.sendJson(record, 'out');
    }
};
