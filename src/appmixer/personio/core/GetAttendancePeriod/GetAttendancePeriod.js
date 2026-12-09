'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { attendancePeriodId } = context.messages.in.content;
        if (lib.isEmpty(attendancePeriodId)) {
            throw new context.CancelError('Attendance Period ID is required!');
        }
        const id = lib.requireId(context, attendancePeriodId, 'Attendance Period ID');

        const { data } = await lib.request(context, { path: '/v2/attendance-periods/' + id });
        return context.sendJson(lib.withoutMeta(data), 'out');
    }
};
