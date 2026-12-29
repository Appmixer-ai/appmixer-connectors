'use strict';

const lib = require('../lib');

// A private dynamic source: one cached request, errors suppressed in the inspector.
module.exports = {

    async receive(context) {

        const { siteUrl } = context.messages.in.content;

        try {
            if (!siteUrl) {
                if (context.properties.isSource) {
                    return context.sendJson({ items: [] }, 'out');
                }
                throw new context.CancelError('Site URL is required!');
            }
            const list = () => lib.listSitemaps(context, siteUrl)
                .then(sitemaps => sitemaps.map(sitemap => ({ path: sitemap.path, type: sitemap.type })));
            const items = context.properties.isSource
                ? await lib.callEndpointCached(context, { source: 'sitemaps', siteUrl }, list)
                : await list();
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(sitemap => ({ label: sitemap.path, value: sitemap.path }));
    }
};
