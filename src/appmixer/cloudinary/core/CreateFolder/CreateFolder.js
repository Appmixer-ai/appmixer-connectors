'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { folderPath } = context.messages.in.content;
        const path = folderPath ? lib.encodeFolderPath(folderPath) : '';
        if (!path) {
            throw new context.CancelError('Folder Path is required!');
        }

        // Admin API: POST /folders/:folder
        const { data } = await lib.apiRequest(context, { method: 'POST', path: '/folders/' + path });
        return context.sendJson({ success: data.success, path: data.path, name: data.name }, 'out');
    }
};
