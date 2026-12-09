'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { userIdentityId, userIdentityKey } = context.messages.in.content;

        if (!userIdentityId && !userIdentityKey) {
            throw new context.CancelError('User Identity or User Identity Key is required!');
        }

        const body = await lib.request(context, '/user_identities/get', lib.compact({
            user_identity_id: userIdentityId,
            user_identity_key: userIdentityKey
        }));

        return context.sendJson(body.user_identity, 'out');
    }
};
