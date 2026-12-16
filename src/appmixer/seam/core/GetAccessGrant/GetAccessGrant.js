'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { accessGrantId, accessGrantKey } = context.messages.in.content;

        if (!accessGrantId && !accessGrantKey) {
            throw new context.CancelError('Access Grant ID or Access Grant Key is required!');
        }

        const body = await lib.request(context, '/access_grants/get', lib.compact({
            access_grant_id: accessGrantId,
            access_grant_key: accessGrantKey
        }));

        return context.sendJson(body.access_grant, 'out');
    }
};
