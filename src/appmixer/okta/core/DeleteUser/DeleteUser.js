'use strict';

const lib = require('../../lib');

// DELETE /api/v1/users/{id}
// Okta Management API, operation deleteUser (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
// Okta deletes only DEPROVISIONED users: on any other user the first DELETE deactivates, and a
// second DELETE deletes. The component reads the status and sends as many as needed.
module.exports = {

    async receive(context) {

        const { userId, sendEmail } = context.messages.in.content;

        if (!userId) {
            throw new context.CancelError('User ID is required!');
        }

        const id = lib.requireId(context, userId, 'User ID');
        const params = { sendEmail: sendEmail ? 'true' : 'false' };

        const user = await lib.getUser(context, id);
        if (user.status !== 'DEPROVISIONED') {
            await lib.request(context, { method: 'DELETE', path: '/api/v1/users/' + id, params });
        }
        await lib.request(context, { method: 'DELETE', path: '/api/v1/users/' + id, params });

        return context.sendJson({}, 'out');
    }
};
