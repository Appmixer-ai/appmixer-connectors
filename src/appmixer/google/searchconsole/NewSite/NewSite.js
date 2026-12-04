'use strict';

const lib = require('../lib');

module.exports = {

    async tick(context) {

        let lock;
        try {
            lock = await context.lock(context.componentId, { ttl: 5 * 60 * 1000, maxRetryCount: 0 });
        } catch (err) {
            // Another tick is still running.
            return;
        }
        try {
            // sites.list returns every property in one response, so nothing is cut off by paging.
            const sites = await lib.listSites(context);
            const state = context.state || {};
            const known = Array.isArray(state.known) ? new Set(state.known) : null;

            // An empty answer while sites were known is not saved: the next tick would fire
            // every known site again.
            if (known?.size && !sites.length) {
                return;
            }

            if (known) {
                for (const site of sites.filter(site => !known.has(site.siteUrl))) {
                    await context.sendJson(site, 'out');
                }
            }

            await context.saveState({ known: sites.map(site => site.siteUrl) });
        } finally {
            await lock.unlock();
        }
    },

    async test(context) {

        // The API has no creation time for a property, so the first one listed is the example.
        const sites = await lib.listSites(context);
        if (!sites.length) {
            throw new context.CancelError('The account has no Search Console properties to use as test data. Add a property first.');
        }
        return context.sendJson(sites[0], 'out');
    }
};
