'use strict';

const lib = require('../../lib');

// PUT /provisioning/hrdp/Users/{id}/Credentials  { username, email }
// Both fields are required by the API.
module.exports = {

    async receive(context) {

        const { userId, userName, email } = context.messages.in.content;

        if (!userId) {
            throw new context.CancelError('User ID is required!');
        }
        if (!userName) {
            throw new context.CancelError('Username is required!');
        }
        if (!email) {
            throw new context.CancelError('Email is required!');
        }

        const id = lib.requireId(context, userId, 'User ID');
        await lib.request(context, {
            method: 'PUT',
            path: `/provisioning/hrdp/Users/${id}/Credentials`,
            data: { username: String(userName).trim(), email: String(email).trim() }
        });

        return context.sendJson({}, 'out');
    }
};
