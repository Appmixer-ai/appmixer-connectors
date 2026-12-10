'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { leadId } = context.messages.in.content;
        if (!leadId) {
            throw new context.CancelError('Lead ID is required!');
        }

        const body = await lib.request(context, { path: '/leads/' + encodeURIComponent(leadId) });
        return context.sendJson(body.data, 'out');
    }
};
