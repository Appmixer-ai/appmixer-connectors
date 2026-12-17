'use strict';

const lib = require('../../lib');

const readChanges = (context, input) => {

    const tags = lib.isEmpty(input.tagIds) ? undefined : lib.normalizeMultiselectInput(input.tagIds, context, 'Tag IDs');
    const changes = lib.compact({
        activeStart: lib.toDate(context, input.positionStart, 'Position Start'),
        activeEnd: lib.toDate(context, input.positionEnd, 'Position End'),
        positionEndReason: lib.textInput(input.positionEndReason),
        managerId: lib.textInput(input.managerId),
        tagIds: tags,
        employmentForm: lib.textInput(input.employmentForm),
        typeOfWork: lib.textInput(input.typeOfWork),
        workTimeAgreementId: lib.textInput(input.workTimeAgreementId),
        partTimeFactor: lib.toNumber(context, input.partTimeFactor, 'Part-Time Factor')
    });
    if (!Object.keys(changes).length) {
        throw new context.CancelError('Set at least one field to change.');
    }
    changes.changeDate = lib.toDate(context, input.changeDate, 'Change Date');
    return changes;
};

/**
 * The PUT body: the position as Visma returned it (without its read-only properties) with the changes.
 * Timeline fields (employment form, type of work, work time agreement, part-time factor) change from the
 * Change Date when one is set (the old value ends the day before), otherwise the current value is
 * corrected. Ending the position needs a Position End Reason (Visma rejects an end without one).
 */
const mergePosition = (context, position, changes, day = lib.today()) => {

    const body = lib.withoutKeys(position, lib.POSITION_READ_ONLY);
    if (changes.activeStart !== undefined) body.activeStart = changes.activeStart;
    if (changes.activeEnd !== undefined) body.activeEnd = changes.activeEnd;
    if (changes.positionEndReason !== undefined) body.positionEndReason = changes.positionEndReason;
    if (changes.activeEnd !== undefined && lib.isEmpty(body.positionEndReason)) {
        throw new context.CancelError('Position End Reason is required when the position ends.');
    }
    if (changes.managerId !== undefined) body.manager = changes.managerId;
    if (changes.tagIds !== undefined) body.tags = changes.tagIds;
    const options = { changeDate: changes.changeDate, day };
    if (changes.employmentForm !== undefined) {
        body.employmentForm = lib.setTimelineValue(body.employmentForm, changes.employmentForm, options);
    }
    if (changes.typeOfWork !== undefined) {
        body.typeOfWork = lib.setTimelineValue(body.typeOfWork, changes.typeOfWork, options);
    }
    if (changes.workTimeAgreementId !== undefined) {
        body.workTimeAgreement = lib.setTimelineValue(body.workTimeAgreement, changes.workTimeAgreementId, options);
    }
    if (changes.partTimeFactor !== undefined) {
        body.partTimeFactors = lib.setTimelineValue(body.partTimeFactors, changes.partTimeFactor, options);
    }
    return body;
};

module.exports = {

    mergePosition,

    async receive(context) {

        return lib.runWrite(context, {
            submit: async () => {
                const input = context.messages.in.content;
                const employeeId = lib.requireId(context, input.employeeId, 'Employee ID');
                const positionId = lib.requireId(context, input.positionId, 'Position ID');
                const changes = readChanges(context, input);
                const day = lib.today();
                const path = '/employees/' + employeeId + '/positions/' + positionId;
                const response = await lib.replaceWithEtag(context, path,
                    position => mergePosition(context, position, changes, day));
                return {
                    response,
                    echo: { employeeId: decodeURIComponent(employeeId), positionId: decodeURIComponent(positionId) }
                };
            },
            finish: async (job, { employeeId, positionId }) => {
                const record = await lib.getPositionOutput(context, employeeId, positionId);
                return context.sendJson({ ...record, warnings: lib.jobWarnings(job) }, 'out');
            }
        });
    }
};
