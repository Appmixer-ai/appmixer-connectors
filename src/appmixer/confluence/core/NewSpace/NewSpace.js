'use strict';

const lib = require('../../lib');

// Space ids grow with creation, so "newest first" is a descending id sort.
// Shared by tick() and test() so both emit the same shape.
function fetchNewest(context, limit) {

    return lib.listSpaces(context, { sort: '-id', limit });
}

const isNewer = (id, floor) => {
    try {
        return BigInt(id) > BigInt(floor);
    } catch (err) {
        return String(id) > String(floor);
    }
};

module.exports = {

    async tick(context) {

        const { items, hasMore } = await fetchNewest(context, 250);

        const known = Array.isArray(context.state.known) ? new Set(context.state.known) : null;
        // An empty answer while spaces are known must not become the state.
        if (known?.size && !items.length) {
            return;
        }

        if (known) {
            const { floor } = context.state;
            const newItems = items.filter(item => !known.has(item.id) && (!floor || isNewer(item.id, floor)));
            for (const item of newItems.reverse()) {
                await context.sendJson(item, 'out');
            }
        }

        const oldest = items[items.length - 1];
        await context.saveState({
            known: items.map(item => item.id),
            floor: oldest && hasMore ? oldest.id : null
        });
    },

    async test(context) {

        const { items } = await fetchNewest(context, 1);
        if (!items.length) {
            throw new context.CancelError('No space found to use as an example.');
        }
        return context.sendJson(items[0], 'out');
    }
};
