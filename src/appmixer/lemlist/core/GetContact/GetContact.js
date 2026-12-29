'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { contact } = context.messages.in.content;

        if (!contact) {
            throw new context.CancelError('Contact ID or Email is required!');
        }

        const { data } = await lib.apiRequest(context, { path: '/contacts/' + lib.segment(contact) });
        return context.sendJson(data, 'out');
    }
};
