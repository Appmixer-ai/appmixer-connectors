'use strict';

const lib = require('../../lib');

// Private dropdown source: one page (100) of the sites the account can access.
module.exports = {

    async receive(context) {

        try {
            const fetchSites = async () => {
                const sites = await lib.request(context, { path: '/sites', params: { per_page: lib.PAGE_SIZE, filter: 'all' } });
                return (Array.isArray(sites) ? sites : []).map(site => ({
                    id: site.id,
                    name: site.name,
                    url: site.ssl_url || site.url
                }));
            };
            const items = context.properties.isSource
                ? await lib.callCached(context, { source: 'sites' }, fetchSites)
                : await fetchSites();
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(site => ({ label: site.name, value: site.id }));
    }
};
