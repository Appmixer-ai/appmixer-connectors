'use strict';

const lib = require('../../lib');

// DELETE /api/v1/groups/{groupId}/users/{userId}
// Okta Management API, operation unassignUserFromGroup (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
module.exports = {

    async receive(context) {

        const content = context.messages.in.content;

        if (!content.groupId) {
            throw new context.CancelError('Group is required!');
        }
        if (!content.userId) {
            throw new context.CancelError('User ID is required!');
        }

        const groupId = lib.requireId(context, content.groupId, 'Group');
        const userId = lib.requireId(context, content.userId, 'User ID');

        await lib.request(context, {
            method: 'DELETE',
            path: '/api/v1/groups/' + groupId + '/users/' + userId
        });

        return context.sendJson({ groupId, userId }, 'out');
    }
};
