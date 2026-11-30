'use strict';

const lib = require('../../lib');

// POST /api/v1/users/{id}/lifecycle/unsuspend
// Okta Management API, operation unsuspendUser (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
// Okta unsuspends only SUSPENDED users and answers 400 for any other status.
// The lifecycle operation answers without the user; the user is read back so the output shows
// the new status.
module.exports = {

    async receive(context) {

        const { userId } = context.messages.in.content;

        if (!userId) {
            throw new context.CancelError('User ID is required!');
        }

        const id = lib.requireId(context, userId, 'User ID');

        await lib.request(context, {
            method: 'POST',
            path: '/api/v1/users/' + id + '/lifecycle/unsuspend'
        });

        const user = await lib.getUser(context, id);
        return context.sendJson(lib.mapUser(user), 'out');
    }
};
