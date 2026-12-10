'use strict';

const lib = require('../../lib');

// Recently modified pages first; shared by tick() and test() so both emit the same shape.
function fetchRecentlyModified(context, limit) {

    const { spaceId } = context.properties;
    return lib.listPages(context, { spaceId, sort: '-modified-date', limit });
}

const versionOf = (page) => (page.version && page.version.number) || 0;
const modifiedAt = (page) => (page.version && page.version.createdAt) || '';

module.exports = {

    async tick(context) {

        const { items } = await fetchRecentlyModified(context, 250);

        // versions: page id → version number seen on the last tick.
        // since: the newest version time seen so far.
        const versions = context.state.versions && typeof context.state.versions === 'object'
            ? context.state.versions
            : null;
        const { since } = context.state;

        // An empty answer while pages are known must not become the state.
        if (versions && Object.keys(versions).length && !items.length) {
            return;
        }

        if (versions) {
            const updated = items.filter(page => {
                const number = versionOf(page);
                if (number < 2) {
                    // Version 1 is the page as created: that is New Page, not an update.
                    return false;
                }
                if (versions[page.id] !== undefined) {
                    return number > versions[page.id];
                }
                // Not on the last page read: updated only if this version is newer than anything seen.
                return Boolean(since) && modifiedAt(page) > since;
            });
            for (const page of updated.reverse()) {
                await context.sendJson(page, 'out');
            }
        }

        const newest = items.reduce((max, page) => (modifiedAt(page) > max ? modifiedAt(page) : max), since || '');
        await context.saveState({
            versions: Object.fromEntries(items.map(page => [page.id, versionOf(page)])),
            since: newest || null
        });
    },

    async test(context) {

        const { items } = await fetchRecentlyModified(context, 1);
        if (!items.length) {
            throw new context.CancelError('No page found to use as an example. Create and edit a page in Confluence and run the test again.');
        }
        return context.sendJson(items[0], 'out');
    }
};
