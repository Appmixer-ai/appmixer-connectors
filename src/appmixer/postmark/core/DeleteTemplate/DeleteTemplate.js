'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { template } = context.messages.in.content;

        if (!template) {
            throw new context.CancelError('Template is required!');
        }

        await lib.request(context, {
            method: 'DELETE',
            path: `/templates/${encodeURIComponent(String(template).trim())}`
        });

        return context.sendJson({}, 'out');
    }
};
