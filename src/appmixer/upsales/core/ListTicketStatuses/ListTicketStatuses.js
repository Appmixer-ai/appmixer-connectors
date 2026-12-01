'use strict';

const lib = require('../../lib');

module.exports = {

    // https://api.upsales.com/ - Support tickets: GET /ticketStatus (one page, maximum page size)
    async receive(context) {

        const query = { limit: lib.MAX_PAGE_SIZE };
        try {
            const { items } = context.properties.isSource
                ? await lib.listCached(context, '/ticketStatus', query)
                : await lib.list(context, '/ticketStatus', query);
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ items }) {

        return (items || []).filter(item => item && item.id !== undefined).map(item => ({
            label: item.name ? String(item.name) : String(item.id),
            value: String(item.id)
        }));
    }
};
