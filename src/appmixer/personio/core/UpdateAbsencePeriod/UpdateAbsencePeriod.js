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
        // Personio patches the dates only as a pair (422 "Both starts_from and ends_at must be
        // provided when patching dates"): keep the stored boundary the input leaves out.
        if (!body.starts_from !== !body.ends_at) {
            const stored = await lib.getAbsencePeriod(context, id);
            const missing = body.starts_from ? 'ends_at' : 'starts_from';
            const { date_time: dateTime, type } = stored[missing] || {};
            body[missing] = lib.compact({ date_time: dateTime, type });
        }

        // PATCH /v2/absence-periods/{id} answers 204 or an application/problem+json error and
        // rejects a request that accepts application/json only (400 validation.request.accept.notAllowed).
        await lib.request(context, {
            method: 'PATCH',
            path: '/v2/absence-periods/' + id,
            headers: { 'Accept': 'application/json, application/problem+json' },
            params: input.skipApproval ? { skip_approval: true } : undefined,
            data: body
        });
        return context.sendJson({}, 'out');
    }
};
