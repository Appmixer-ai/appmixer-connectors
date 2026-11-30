'use strict';

const lib = require('../../lib');

// DELETE /api/v1/apps/{appId}/users/{userId}
// Okta Management API, operation unassignUserFromApplication (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
module.exports = {

    async receive(context) {

        const content = context.messages.in.content;

        if (!content.appId) {
            throw new context.CancelError('Application is required!');
        }
        if (!content.userId) {
            throw new context.CancelError('User ID is required!');
        }

        const appId = lib.requireId(context, content.appId, 'Application');
        const userId = lib.requireId(context, content.userId, 'User ID');

        await lib.request(context, {
            method: 'DELETE',
            path: '/api/v1/apps/' + appId + '/users/' + userId,
            params: { sendEmail: content.sendEmail ? 'true' : 'false' }
        });

        return context.sendJson({ appId, userId }, 'out');
    }
};
