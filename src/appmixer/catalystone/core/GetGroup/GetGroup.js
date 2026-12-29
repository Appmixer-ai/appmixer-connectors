'use strict';

const lib = require('../../lib');

// GET /provisioning/scim/Groups/{id} or /provisioning/hrdp/Groups/{id}
module.exports = {

    async receive(context) {

        const { directory, groupId } = context.messages.in.content;

        if (!groupId) {
            throw new context.CancelError('Group ID is required!');
        }

        const id = lib.requireId(context, groupId, 'Group ID');
        const basePath = lib.directoryPath(context, directory);
        const { data } = await lib.request(context, { path: `${basePath}/Groups/${id}` });

        return context.sendJson(data, 'out');
    }
};
