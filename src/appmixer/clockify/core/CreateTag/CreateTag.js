'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { name } = context.messages.in.content;
        if (!name) {
            throw new context.CancelError('Name is required!');
        }

        const workspaceId = await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId);
        const response = await lib.apiRequest(context, {
            method: 'POST',
            path: lib.workspacePath(workspaceId, 'tags'),
            data: { name }
        });
        return context.sendJson(response.data, 'out');
    }
};
