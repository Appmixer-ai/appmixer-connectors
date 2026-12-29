'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const input = context.messages.in.content;
        const id = lib.requireId(context, input.attendancePeriodId, 'Attendance Period ID');

        const { start, end } = lib.attendanceTimes(context, input);
        const body = lib.compact({
            start,
            end,
            comment: input.comment,
            project: lib.isEmpty(input.projectId) ? undefined : { id: String(input.projectId).trim() }
        });
        if (!Object.keys(body).length) {
            throw new context.CancelError('Set at least one field to update.');
        }

        await lib.request(context, {
            method: 'PATCH',
            path: '/v2/attendance-periods/' + id,
            params: input.skipApproval ? { skip_approval: true } : undefined,
            data: body
        });
        return context.sendJson({}, 'out');
    }
};
