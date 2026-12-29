'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { timeEntryId } = context.messages.in.content;
        if (!timeEntryId) {
            throw new context.CancelError('Time Entry ID is required!');
        }

        const workspaceId = await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId);
        await lib.apiRequest(context, {
            method: 'DELETE',
            path: lib.workspacePath(workspaceId, 'time-entries', timeEntryId)
        });
        return context.sendJson({}, 'out');
    }
};
