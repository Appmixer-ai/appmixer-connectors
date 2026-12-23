'use strict';

const lib = require('../../lib');

// The newest blog posts first; shared by tick() and test() so both emit the same shape.
function fetchNewest(context, limit) {

    const { spaceId } = context.properties;
    return lib.listBlogPosts(context, { spaceId, sort: '-created-date', limit });
}

module.exports = {

    async tick(context) {

        const { items, hasMore } = await fetchNewest(context, 250);

        const known = Array.isArray(context.state.known) ? new Set(context.state.known) : null;
        // An empty answer while blog posts are known must not become the state: the next tick
        // would fire the whole page again.
        if (known?.size && !items.length) {
            return;
        }

        if (known) {
            // An unseen blog post no newer than the floor was pulled onto a truncated page; it is not new.
            const { floor } = context.state;
            const newItems = items.filter(item => !known.has(item.id) && (!floor || item.createdAt > floor));
            // Oldest first, so the flow sees them in creation order.
            for (const item of newItems.reverse()) {
                await context.sendJson(item, 'out');
            }
        }

        const oldest = items[items.length - 1];
        await context.saveState({
            known: items.map(item => item.id),
            floor: oldest && hasMore ? oldest.createdAt : null
        });
    },

    async test(context) {

        const { items } = await fetchNewest(context, 1);
        if (!items.length) {
            throw new context.CancelError('No blog post found to use as an example. Create one in Confluence and run the test again.');
        }
        return context.sendJson(items[0], 'out');
    }
};
