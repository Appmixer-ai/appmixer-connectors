'use strict';

const lib = require('../lib');

/**
 * What a tick remembers of a sitemap.
 * @param {object} sitemap
 * @returns {{lastDownloaded: (string|null), errors: number, warnings: number}}
 */
const snapshot = sitemap => ({
    lastDownloaded: sitemap.lastDownloaded || null,
    errors: Number(sitemap.errors || 0),
    warnings: Number(sitemap.warnings || 0)
});

/**
 * Whether a sitemap changed since the previous tick: Google downloaded it again, or it has
 * more errors or warnings than before. A sitemap first seen after the baseline fires once it
 * has been downloaded.
 * @param {object|undefined} previous snapshot from the state
 * @param {object} current snapshot
 * @returns {boolean}
 */
function isProcessed(previous, current) {

    if (!previous) {
        return Boolean(current.lastDownloaded);
    }
    if (current.lastDownloaded && current.lastDownloaded !== previous.lastDownloaded) {
        return true;
    }
    return current.errors > previous.errors || current.warnings > previous.warnings;
}

const listSitemaps = (context) => {

    const { siteUrl } = context.properties;
    if (!siteUrl) {
        throw new context.CancelError('Site URL is required!');
    }
    // sitemaps.list returns every submitted sitemap in one response.
    return lib.listSitemaps(context, siteUrl);
};

module.exports = {

    isProcessed,

    async tick(context) {

        let lock;
        try {
            lock = await context.lock(context.componentId, { ttl: 5 * 60 * 1000, maxRetryCount: 0 });
        } catch (err) {
            // Another tick is still running.
            return;
        }
        try {
            const sitemaps = await listSitemaps(context);
            const state = context.state || {};
            const known = state.known && typeof state.known === 'object' ? state.known : null;

            // An empty answer while sitemaps were known is not saved: the next tick would treat
            // every sitemap as new.
            if (known && Object.keys(known).length && !sitemaps.length) {
                return;
            }

            const next = {};
            for (const sitemap of sitemaps) {
                const current = snapshot(sitemap);
                if (known && isProcessed(known[sitemap.path], current)) {
                    await context.sendJson(sitemap, 'out');
                }
                next[sitemap.path] = current;
            }

            await context.saveState({ known: next });
        } finally {
            await lock.unlock();
        }
    },

    async test(context) {

        const sitemaps = (await listSitemaps(context)).filter(sitemap => sitemap.lastDownloaded);
        if (!sitemaps.length) {
            throw new context.CancelError(`No sitemap of ${context.properties.siteUrl} has been downloaded by Google yet to use as test data. Submit a sitemap and wait until Google reads it.`);
        }
        const latest = sitemaps.reduce((newest, sitemap) => (
            Date.parse(sitemap.lastDownloaded) > Date.parse(newest.lastDownloaded) ? sitemap : newest
        ));
        return context.sendJson(latest, 'out');
    }
};
