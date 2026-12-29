'use strict';

const lib = require('../../lib');

const SEARCH = { path: '/contacts/search', collection: 'data' };

/**
 * Search filters of the trigger: contacts created in the polling window, optionally of one role.
 * @param {object} properties
 * @returns {Array<object>}
 */
function buildFilters(properties = {}) {

    const filters = [lib.createdInWindowFilter()];
    if (properties.role) {
        filters.push({ field: 'role', operator: '=', value: properties.role });
    }
    return filters;
}

module.exports = {

    async tick(context) {

        const { emit, state } = await lib.pollNewest(context, {
            ...SEARCH,
            filters: buildFilters(context.properties)
        });

        for (const contact of emit) {
            await context.sendJson(contact, 'out');
        }

        if (state) {
            await context.saveState(state);
        }
    },

    // Flow Test Mode: emit the newest matching contact. Read-only, no state writes.
    async test(context) {

        const { items } = await lib.searchNewest(context, {
            ...SEARCH,
            filters: buildFilters(context.properties),
            perPage: 1
        });

        if (!items.length) {
            throw new context.CancelError('No matching contact was created in the last 30 days to use as test data. '
                + 'Create a contact in Intercom and test again.');
        }
        return context.sendJson(items[0], 'out');
    }
};
