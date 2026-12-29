'use strict';

const lib = require('../../lib');

// GET /provisioning/scim/Users/{id} or /provisioning/hrdp/Users/{id}
module.exports = {

    async receive(context) {

        const { directory, userId } = context.messages.in.content;

        if (!userId) {
            throw new context.CancelError('User ID is required!');
        }

        const id = lib.requireId(context, userId, 'User ID');
        const basePath = lib.directoryPath(context, directory);
        const { data } = await lib.request(context, { path: `${basePath}/Users/${id}` });

        return context.sendJson(lib.toUser(data), 'out');
    }
};
