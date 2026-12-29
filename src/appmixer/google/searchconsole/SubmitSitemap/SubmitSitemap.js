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

        const path = lib.resolveFeedpath(context, siteUrl, feedpath);
        // sitemaps.submit answers with an empty body.
        await lib.request(context, { method: 'PUT', path: lib.sitemapPath(context, siteUrl, path) });
        return context.sendJson({ siteUrl, path }, 'out');
    }
};
