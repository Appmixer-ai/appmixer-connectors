'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { siteId } = context.messages.in.content;

        if (!siteId) {
            throw new context.CancelError('Site is required!');
        }

        const site = await lib.getSite(context, siteId);
        return context.sendJson(site, 'out');
    }
};
