'use strict';

const lib = require('../../lib');

// POST /v3/lists/{list_address}/members
module.exports = {

    async receive(context) {

        const { listAddress, address, name, vars, subscribed, upsert } = context.messages.in.content;
        const list = lib.requireSegment(context, listAddress, 'Mailing List');

        if (lib.isEmpty(address)) {
            throw new context.CancelError('Member Address is required!');
        }

        const variables = lib.parseJsonObject(context, vars, 'Variables');
        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/v3/lists/' + list + '/members',
            multipart: {
                address,
                name,
                vars: variables ? JSON.stringify(variables) : undefined,
                subscribed: subscribed === false || subscribed === 'false' ? 'no' : 'yes',
                upsert: upsert === true || upsert === 'true' ? 'yes' : 'no'
            }
        });
        return context.sendJson((data && data.member) || {}, 'out');
    }
};
