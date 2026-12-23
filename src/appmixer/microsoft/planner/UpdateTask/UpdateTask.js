'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const {
            taskId,
            title,
            bucketId,
            percentComplete,
            priority,
            startDateTime,
            dueDateTime,
            assigneeIds,
            unassignIds
        } = context.messages.in.content;

        if (!taskId) {
            throw new context.CancelError('Task ID is required!');
        }

        const body = {};
        if (title) {
            body.title = title;
        }
        if (bucketId) {
            body.bucketId = bucketId;
        }
        if (percentComplete !== undefined && percentComplete !== null && percentComplete !== '') {
            body.percentComplete = lib.toPercentComplete(context, percentComplete);
        }
        if (priority) {
            body.priority = lib.toPriority(context, priority);
        }
        if (startDateTime) {
            body.startDateTime = lib.toIsoDate(context, startDateTime, 'Start Date');
        }
        if (dueDateTime) {
            body.dueDateTime = lib.toIsoDate(context, dueDateTime, 'Due Date');
        }
        const assignments = lib.buildAssignments(assigneeIds, unassignIds);
        if (assignments) {
            body.assignments = assignments;
        }

        if (Object.keys(body).length === 0) {
            throw new context.CancelError('Provide at least one field to update.');
        }

        await lib.patchWithEtag(context, `/planner/tasks/${encodeURIComponent(taskId)}`, body);

        return context.sendJson({}, 'out');
    }
};
