'use strict';

const lib = require('../../lib');

// PUT /v3/lists/{list_address}/members/{member_address}: fields left empty stay unchanged.
module.exports = {

    async receive(context) {

        const { listAddress, memberAddress, newAddress, name, vars, subscribed } = context.messages.in.content;
        if (lib.isEmpty(listAddress)) {
            throw new context.CancelError('Mailing List is required!');
        }
        if (lib.isEmpty(memberAddress)) {
            throw new context.CancelError('Member Address is required!');
        }

        const list = lib.requireSegment(context, listAddress, 'Mailing List');
        const member = lib.requireSegment(context, memberAddress, 'Member Address');

        const variables = lib.parseJsonObject(context, vars, 'Variables');
        await lib.request(context, {
            method: 'PUT',
            path: '/v3/lists/' + list + '/members/' + member,
            multipart: {
                address: newAddress,
                name,
                vars: variables ? JSON.stringify(variables) : undefined,
                subscribed
            }
        });
        return context.sendJson({}, 'out');
    }
};
