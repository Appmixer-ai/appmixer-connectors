'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { siteUrl } = context.messages.in.content;

        if (!siteUrl) {
            throw new context.CancelError('Site URL is required!');
        }

        const path = lib.sitePath(context, siteUrl);
        // sites.add answers with an empty body; read the site back for its permission level.
        await lib.request(context, { method: 'PUT', path });
        const site = await lib.request(context, { path });
        return context.sendJson(site, 'out');
    }
};
