'use strict';

const lib = require('../../lib');

// DELETE /v3/lists/{list_address}/members/{member_address}
module.exports = {

    async receive(context) {

        const { listAddress, memberAddress } = context.messages.in.content;
        if (lib.isEmpty(listAddress)) {
            throw new context.CancelError('Mailing List is required!');
        }
        if (lib.isEmpty(memberAddress)) {
            throw new context.CancelError('Member Address is required!');
        }

        const list = lib.requireSegment(context, listAddress, 'Mailing List');
        const member = lib.requireSegment(context, memberAddress, 'Member Address');

        await lib.request(context, { method: 'DELETE', path: '/v3/lists/' + list + '/members/' + member });
        return context.sendJson({}, 'out');
    }
};
