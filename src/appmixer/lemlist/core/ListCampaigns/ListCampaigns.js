'use strict';

const lib = require('../../lib');

// A private dynamic source for campaign fields: one cached request with the API's maximum page size
// (the 100 newest campaigns), errors suppressed in the inspector.
module.exports = {

    async receive(context) {

        try {
            const params = {
                version: 'v2',
                limit: lib.CAMPAIGNS_PAGE_SIZE,
                page: 1,
                sortBy: 'createdAt',
                sortOrder: 'desc'
            };
            const data = context.properties.isSource
                ? await lib.getCached(context, '/campaigns', params)
                : (await lib.apiRequest(context, { path: '/campaigns', params })).data;
            const items = lib.campaignsFrom(data)
                .map(item => ({ _id: item['_id'], name: item.name, status: item.status }));
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(item => ({
            label: (item.name || item['_id']) + (item.status ? ' (' + item.status + ')' : ''),
            value: item['_id']
        }));
    }
};
