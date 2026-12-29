'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const input = context.messages.in.content;
        const personId = lib.requireId(context, input.personId, 'Person ID');
        if (lib.isEmpty(input.date)) {
            throw new context.CancelError('Date is required!');
        }
        if (lib.isEmpty(input.startTime)) {
            throw new context.CancelError('Start Time is required!');
        }

        // Times are local to the person (no offset), as Personio stores them.
        const { start, end } = lib.attendanceTimes(context, input);
        const body = lib.compact({
            person: { id: decodeURIComponent(personId) },
            type: input.type || 'WORK',
            start,
            end,
            comment: input.comment,
            project: lib.isEmpty(input.projectId) ? undefined : { id: String(input.projectId).trim() }
        });

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/v2/attendance-periods',
            params: input.skipApproval ? { skip_approval: true } : undefined,
            data: body
        });
        // The create response holds the ID only; return the stored period.
        const period = await lib.getAttendancePeriod(context, data.id);
        return context.sendJson(period, 'out');
    }
};
