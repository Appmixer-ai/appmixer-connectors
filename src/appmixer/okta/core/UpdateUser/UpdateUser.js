'use strict';

const lib = require('../../lib');

// POST /api/v1/users/{id} - partial update: only the attributes sent are changed.
// Okta Management API, operation updateUser (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
module.exports = {

    async receive(context) {

        const content = context.messages.in.content;

        if (!content.userId) {
            throw new context.CancelError('User ID is required!');
        }

        const userId = lib.requireUserKey(context, content.userId, 'User ID');

        const profile = lib.buildProfile(context, content);
        if (!Object.keys(profile).length) {
            throw new context.CancelError('Set at least one profile attribute to update.');
        }

        const response = await lib.request(context, {
            method: 'POST',
            path: '/api/v1/users/' + userId,
            data: { profile }
        });

        return context.sendJson(lib.mapUser(response.data), 'out');
    }
};
