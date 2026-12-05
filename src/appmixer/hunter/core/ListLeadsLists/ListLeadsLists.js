'use strict';

const lib = require('../../lib');

// A private dynamic source: one cached request of 100 lists, errors suppressed in the inspector.
module.exports = {

    async receive(context) {

        try {
            const body = await lib.callEndpointCached(context, '/leads_lists', { limit: 100 });
            const items = ((body.data && body.data.leads_lists) || []).map(item => ({
                id: item.id,
                name: item.name,
                type: item.type
            }));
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
            label: item.type === 'dynamic' ? item.name + ' (dynamic)' : item.name,
            value: String(item.id)
        }));
    }
};
