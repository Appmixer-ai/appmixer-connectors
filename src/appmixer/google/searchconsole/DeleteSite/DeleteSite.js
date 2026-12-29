'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { siteUrl } = context.messages.in.content;

        if (!siteUrl) {
            throw new context.CancelError('Site URL is required!');
        }

        await lib.request(context, { method: 'DELETE', path: lib.sitePath(context, siteUrl) });
        return context.sendJson({}, 'out');
    }
};
