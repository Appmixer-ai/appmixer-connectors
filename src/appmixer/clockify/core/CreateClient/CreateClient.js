'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { name, email, address, note } = context.messages.in.content;
        if (!name) {
            throw new context.CancelError('Name is required!');
        }

        const workspaceId = await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId);
        const data = { name };
        if (email) {
            data.email = email;
        }
        if (address) {
            data.address = address;
        }
        if (note) {
            data.note = note;
        }

        const response = await lib.apiRequest(context, {
            method: 'POST',
            path: lib.workspacePath(workspaceId, 'clients'),
            data
        });
        return context.sendJson(response.data, 'out');
    }
};
