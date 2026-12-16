'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { userIdentityId } = context.messages.in.content;

        if (!userIdentityId) {
            throw new context.CancelError('User Identity is required!');
        }

        await lib.request(context, '/user_identities/delete', { user_identity_id: userIdentityId });

        return context.sendJson({}, 'out');
    }
};
