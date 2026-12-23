'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { siteUrl } = context.messages.in.content;

        if (!siteUrl) {
            throw new context.CancelError('Site URL is required!');
        }

        const site = await lib.request(context, { path: lib.sitePath(context, siteUrl) });
        return context.sendJson(site, 'out');
    }
};
