'use strict';

const lib = require('../../lib');

// GET /api/v1/users/{id} - the ID, the login or the login short name.
// Okta Management API, operation getUser (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
module.exports = {

    async receive(context) {

        const { userId } = context.messages.in.content;

        if (!userId) {
            throw new context.CancelError('User ID is required!');
        }

        const userKey = lib.requireUserKey(context, userId, 'User ID');
        const user = await lib.getUser(context, userKey);
        return context.sendJson(lib.mapUser(user), 'out');
    }
};
