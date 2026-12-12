'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { projectId, name, assigneeIds, estimate } = context.messages.in.content;
        if (!projectId) {
            throw new context.CancelError('Project is required!');
        }
        if (!name) {
            throw new context.CancelError('Name is required!');
        }

        const workspaceId = await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId);
        const data = { name };
        if (assigneeIds) {
            const assignees = lib.normalizeMultiselectInput(assigneeIds, context, 'Assignees');
            if (assignees.length) {
                data.assigneeIds = assignees;
            }
        }
        if (estimate) {
            data.estimate = estimate;
        }

        const response = await lib.apiRequest(context, {
            method: 'POST',
            path: lib.workspacePath(workspaceId, 'projects', projectId, 'tasks'),
            data
        });
        return context.sendJson(response.data, 'out');
    }
};
