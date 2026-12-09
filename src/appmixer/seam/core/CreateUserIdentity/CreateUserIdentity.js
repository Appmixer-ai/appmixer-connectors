'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { fullName, emailAddress, phoneNumber, userIdentityKey } = context.messages.in.content;

        const body = await lib.request(context, '/user_identities/create', lib.compact({
            full_name: fullName,
            email_address: emailAddress,
            phone_number: phoneNumber,
            user_identity_key: userIdentityKey
        }));

        return context.sendJson(body.user_identity, 'out');
    }
};
