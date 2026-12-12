'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { userId, end } = context.messages.in.content;

        const workspaceId = await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId);
        const user = await lib.resolveUserId(context, userId);
        const endDate = lib.toClockifyDate(context, end, 'End') || lib.toClockifyDate(context, new Date().toISOString(), 'End');

        let response;
        try {
            response = await lib.apiRequest(context, {
                method: 'PATCH',
                path: lib.workspacePath(workspaceId, 'user', user, 'time-entries'),
                data: { end: endDate }
            });
        } catch (err) {
            if (err.response && err.response.status === 404) {
                throw new context.CancelError('The user has no running timer to stop.');
            }
            throw err;
        }
        return context.sendJson(response.data, 'out');
    }
};
