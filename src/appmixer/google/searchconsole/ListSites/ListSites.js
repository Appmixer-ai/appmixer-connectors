'use strict';

const lib = require('../lib');

// A private dynamic source: one cached request, errors suppressed in the inspector.
module.exports = {

    async receive(context) {

        try {
            const items = context.properties.isSource
                ? await lib.callEndpointCached(context, { source: 'sites' }, () => lib.listSites(context))
                : await lib.listSites(context);
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(site => ({ label: site.siteUrl, value: site.siteUrl }));
    }
};
