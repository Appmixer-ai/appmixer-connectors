'use strict';

const lib = require('../../lib');

// DELETE /api/v1/groups/{groupId}
// Okta Management API, operation deleteGroup (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
module.exports = {

    async receive(context) {

        const { groupId: rawGroupId } = context.messages.in.content;

        if (!rawGroupId) {
            throw new context.CancelError('Group is required!');
        }

        const groupId = lib.requireId(context, rawGroupId, 'Group');

        await lib.request(context, { method: 'DELETE', path: '/api/v1/groups/' + groupId });

        return context.sendJson({}, 'out');
    }
};
