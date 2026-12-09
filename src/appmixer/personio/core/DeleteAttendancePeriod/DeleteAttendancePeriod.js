'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { attendancePeriodId } = context.messages.in.content;
        if (lib.isEmpty(attendancePeriodId)) {
            throw new context.CancelError('Attendance Period ID is required!');
        }
        const id = lib.requireId(context, attendancePeriodId, 'Attendance Period ID');

        await lib.request(context, { method: 'DELETE', path: '/v2/attendance-periods/' + id });
        return context.sendJson({}, 'out');
    }
};
