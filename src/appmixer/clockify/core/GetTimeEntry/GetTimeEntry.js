'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { timeEntryId } = context.messages.in.content;
        if (!timeEntryId) {
            throw new context.CancelError('Time Entry ID is required!');
        }

        const workspaceId = await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId);
        const { data } = await lib.apiRequest(context, {
            path: lib.workspacePath(workspaceId, 'time-entries', timeEntryId)
        });
        return context.sendJson(data, 'out');
    }
};
