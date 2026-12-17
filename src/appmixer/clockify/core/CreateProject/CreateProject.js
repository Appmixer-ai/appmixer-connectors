'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { name, clientId, color, billable, isPublic, note } = context.messages.in.content;
        if (!name) {
            throw new context.CancelError('Name is required!');
        }

        const workspaceId = await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId);
        const data = { name, billable: !!billable, isPublic: isPublic !== false };
        if (clientId) {
            data.clientId = clientId;
        }
        if (color) {
            data.color = color;
        }
        if (note) {
            data.note = note;
        }

        const response = await lib.apiRequest(context, {
            method: 'POST',
            path: lib.workspacePath(workspaceId, 'projects'),
            data
        });
        return context.sendJson(response.data, 'out');
    }
};
