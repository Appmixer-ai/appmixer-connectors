'use strict';

const lib = require('../../lib');

// POST /v3/lists. The list's email address is its ID.
module.exports = {

    async receive(context) {

        const { address, name, description, accessLevel, replyPreference } = context.messages.in.content;

        if (lib.isEmpty(address)) {
            throw new context.CancelError('Address is required!');
        }

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/v3/lists',
            multipart: {
                address,
                name,
                description,
                access_level: accessLevel,
                reply_preference: replyPreference
            }
        });
        return context.sendJson((data && data.list) || {}, 'out');
    }
};
