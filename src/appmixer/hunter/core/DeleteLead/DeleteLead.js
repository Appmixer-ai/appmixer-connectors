'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { leadId } = context.messages.in.content;
        if (!leadId) {
            throw new context.CancelError('Lead ID is required!');
        }

        await lib.request(context, { method: 'DELETE', path: '/leads/' + encodeURIComponent(leadId) });
        return context.sendJson({}, 'out');
    }
};
