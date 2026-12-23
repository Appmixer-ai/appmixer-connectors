'use strict';

const lib = require('../../lib');

// POST /api/v1/groups - creates a group of type OKTA_GROUP.
// Okta Management API, operation addGroup (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
module.exports = {

    async receive(context) {

        const { name, description } = context.messages.in.content;

        if (!name) {
            throw new context.CancelError('Name is required!');
        }

        const response = await lib.request(context, {
            method: 'POST',
            path: '/api/v1/groups',
            data: { profile: lib.compact({ name, description }) }
        });

        return context.sendJson(lib.mapGroup(response.data), 'out');
    }
};
