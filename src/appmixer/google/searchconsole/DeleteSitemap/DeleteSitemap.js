'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { siteUrl, feedpath } = context.messages.in.content;

        if (!siteUrl) {
            throw new context.CancelError('Site URL is required!');
        }
        if (!feedpath) {
            throw new context.CancelError('Sitemap URL is required!');
        }

        await lib.request(context, { method: 'DELETE', path: lib.sitemapPath(context, siteUrl, feedpath) });
        return context.sendJson({}, 'out');
    }
};
