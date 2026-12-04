'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const input = context.messages.in.content;
        const id = lib.requireId(context, input.absencePeriodId, 'Absence Period ID');

        const body = lib.compact({
            starts_from: lib.absenceBoundary(context, {
                date: input.startDate, time: input.startTime, half: input.startHalf, label: 'Start', defaultHalf: 'FIRST_HALF'
            }),
            ends_at: lib.absenceBoundary(context, {
                date: input.endDate, time: input.endTime, half: input.endHalf, label: 'End', defaultHalf: 'SECOND_HALF', end: true
            }),
            comment: input.comment
        });
        if (!Object.keys(body).length) {
            throw new context.CancelError('Set at least one field to update.');
        }

        await lib.request(context, {
            method: 'PATCH',
            path: '/v2/absence-periods/' + id,
            params: input.skipApproval ? { skip_approval: true } : undefined,
            data: body
        });
        return context.sendJson({}, 'out');
    }
};
