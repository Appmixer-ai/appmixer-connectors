'use strict';

const lib = require('../../lib');

// POST /api/v1/users?activate={activate}
// Okta Management API, operation createUser (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
module.exports = {

    async receive(context) {

        const content = context.messages.in.content;
        const { firstName, lastName, email, password, activate } = content;

        if (!firstName) {
            throw new context.CancelError('First Name is required!');
        }
        if (!lastName) {
            throw new context.CancelError('Last Name is required!');
        }
        if (!email) {
            throw new context.CancelError('Email is required!');
        }

        const profile = lib.buildProfile(context, content);
        if (!profile.login) {
            profile.login = email;
        }

        const data = { profile };
        if (password) {
            data.credentials = { password: { value: password } };
        }

        const response = await lib.request(context, {
            method: 'POST',
            path: '/api/v1/users',
            params: { activate: activate === false ? 'false' : 'true' },
            data
        });

        return context.sendJson(lib.mapUser(response.data), 'out');
    }
};
