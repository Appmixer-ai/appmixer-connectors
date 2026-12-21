'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { start, end, description, projectId, taskId, tagIds, billable, type } = context.messages.in.content;

        const workspaceId = await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId);
        const data = {
            // Clockify needs a start; an entry without an end is a running timer.
            start: lib.toClockifyDate(context, start, 'Start') || lib.toClockifyDate(context, new Date().toISOString(), 'Start')
        };
        const endDate = lib.toClockifyDate(context, end, 'End');
        if (endDate) {
            data.end = endDate;
        }
        if (description) {
            data.description = description;
        }
        if (projectId) {
            data.projectId = projectId;
        }
        if (taskId) {
            data.taskId = taskId;
        }
        if (tagIds) {
            const tags = lib.normalizeMultiselectInput(tagIds, context, 'Tags');
            if (tags.length) {
                data.tagIds = tags;
            }
        }
        const billableValue = lib.toOptionalBoolean(billable);
        if (billableValue !== undefined) {
            data.billable = billableValue;
        }
        if (type) {
            data.type = type;
        }

        const response = await lib.apiRequest(context, {
            method: 'POST',
            path: lib.workspacePath(workspaceId, 'time-entries'),
            data
        });
        return context.sendJson(response.data, 'out');
    }
};
