'use strict';

const lib = require('../../lib');

// POST /api/v1/apps/{appId}/users
// Okta Management API, operation assignUserToApplication (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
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

        const data = { id: userId, scope: 'USER' };
        if (content.userName) {
            data.credentials = { userName: content.userName };
        }

        const response = await lib.request(context, {
            method: 'POST',
            path: '/api/v1/apps/' + appId + '/users',
            data
        });

        return context.sendJson(lib.mapAppUser(response.data, appId), 'out');
    }
};
