'use strict';

const { makeRequest } = require('../commons');

module.exports = {

    async receive(context) {

        const { displayName, isHidden } = context.messages.in.content;

        if (!displayName) {
            throw new context.CancelError('Folder Name is required!');
        }

        const data = { displayName };
        if (typeof isHidden === 'boolean') {
            data.isHidden = isHidden;
        }

        const { data: folder } = await makeRequest(context, {
            path: '/me/mailFolders',
            method: 'POST',
            data
        });

        return context.sendJson(folder, 'out');
    }
};
