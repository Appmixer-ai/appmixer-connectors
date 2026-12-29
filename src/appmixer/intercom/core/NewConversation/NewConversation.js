'use strict';

const lib = require('../../lib');

const SEARCH = { path: '/conversations/search', collection: 'conversations' };

module.exports = {

    async tick(context) {

        const { emit, state } = await lib.pollNewest(context, {
            ...SEARCH,
            filters: [lib.createdInWindowFilter()]
        });

        for (const conversation of emit) {
            await context.sendJson(conversation, 'out');
        }

        if (state) {
            await context.saveState(state);
        }
    },

    // Flow Test Mode: emit the newest conversation. Read-only, no state writes.
    async test(context) {

        const { items } = await lib.searchNewest(context, {
            ...SEARCH,
            filters: [lib.createdInWindowFilter()],
            perPage: 1
        });

        if (!items.length) {
            throw new context.CancelError('No conversation was created in the last 30 days to use as test data. '
                + 'Start a conversation in Intercom and test again.');
        }
        return context.sendJson(items[0], 'out');
    }
};
