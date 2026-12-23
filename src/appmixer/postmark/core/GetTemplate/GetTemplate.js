'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { template } = context.messages.in.content;

        if (!template) {
            throw new context.CancelError('Template is required!');
        }

        const data = await lib.request(context, {
            path: `/templates/${encodeURIComponent(String(template).trim())}`
        });

        return context.sendJson(data, 'out');
    }
};
