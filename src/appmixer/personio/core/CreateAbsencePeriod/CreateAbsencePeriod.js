'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const input = context.messages.in.content;
        const personId = lib.requireId(context, input.personId, 'Person ID');
        const absenceTypeId = lib.requireId(context, input.absenceTypeId, 'Absence Type');
        if (lib.isEmpty(input.startDate)) {
            throw new context.CancelError('Start Date is required!');
        }

        const startsFrom = lib.absenceBoundary(context, {
            date: input.startDate, time: input.startTime, half: input.startHalf, label: 'Start', defaultHalf: 'FIRST_HALF'
        });
        const endsAt = lib.absenceBoundary(context, {
            date: lib.isEmpty(input.endDate) ? input.startDate : input.endDate,
            time: input.endTime,
            half: input.endHalf,
            label: 'End',
            defaultHalf: 'SECOND_HALF',
            end: true
        });

        const body = lib.compact({
            person: { id: decodeURIComponent(personId) },
            absence_type: { id: decodeURIComponent(absenceTypeId) },
            starts_from: startsFrom,
            ends_at: endsAt,
            comment: input.comment,
            substitute: lib.isEmpty(input.substituteId) ? undefined : { id: String(input.substituteId).trim() }
        });

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/v2/absence-periods',
            params: input.skipApproval ? { skip_approval: true } : undefined,
            data: body
        });
        // The create response holds the ID only; return the stored period.
        const period = await lib.getAbsencePeriod(context, data.id);
        return context.sendJson(period, 'out');
    }
};
