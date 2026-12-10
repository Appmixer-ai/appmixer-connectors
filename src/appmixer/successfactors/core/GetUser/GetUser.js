'use strict';

const lib = require('../../lib');

// GET /odata/v2/User('<userId>') with the core fields and the manager's user ID.
module.exports = {

    async receive(context) {

        const { userId, additionalFields } = context.messages.in.content;

        if (!userId) {
            throw new context.CancelError('User ID is required!');
        }

        // A user ID is always a string key, also when it is all digits.
        const key = encodeURIComponent(lib.quote(String(userId).trim()));
        const record = await lib.getEntity(context, 'User', key, lib.userQuery(context, additionalFields));
        return context.sendJson(lib.mapUser(record), 'out');
    }
};
