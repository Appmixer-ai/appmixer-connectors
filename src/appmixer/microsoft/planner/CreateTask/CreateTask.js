'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const {
            planId,
            bucketId,
            title,
            description,
            assigneeIds,
            priority,
            startDateTime,
            dueDateTime
        } = context.messages.in.content;

        if (!planId) {
            throw new context.CancelError('Plan is required!');
        }
        if (!title) {
            throw new context.CancelError('Title is required!');
        }

        const body = { planId, title };
        if (bucketId) {
            body.bucketId = bucketId;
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
        const assignments = lib.buildAssignments(assigneeIds);
        if (assignments) {
            body.assignments = assignments;
        }

        const { data: task } = await lib.request(context, { method: 'POST', path: '/planner/tasks', data: body });

        if (!description) {
            return context.sendJson(lib.mapTask(task), 'out');
        }

        // The description lives in the task's details resource, which needs its own ETag.
        const taskPath = `/planner/tasks/${encodeURIComponent(task.id)}`;
        await lib.patchWithEtag(context, `${taskPath}/details`, { description });
        // Read the task again: hasDescription and the ETag changed with the details.
        const { data: updated } = await lib.request(context, { path: taskPath });

        return context.sendJson(lib.mapTask(updated), 'out');
    }
};
