'use strict';

const lib = require('../../lib');

// DELETE /v3/lists/{list_address}: removes the list and its members.
module.exports = {

    async receive(context) {

        const { listAddress } = context.messages.in.content;
        if (lib.isEmpty(listAddress)) {
            throw new context.CancelError('Mailing List is required!');
        }

        const list = lib.requireSegment(context, listAddress, 'Mailing List');

        await lib.request(context, { method: 'DELETE', path: '/v3/lists/' + list });
        return context.sendJson({}, 'out');
    }
};
