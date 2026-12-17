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

        const sitemap = await lib.request(context, { path: lib.sitemapPath(context, siteUrl, feedpath) });
        return context.sendJson(sitemap, 'out');
    }
};
