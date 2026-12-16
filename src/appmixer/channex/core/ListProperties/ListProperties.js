'use strict';

const lib = require('../../lib');

// A private dynamic source for property fields: one cached request (GET /properties/options is not
// paginated), errors suppressed in the inspector.
module.exports = {

    async receive(context) {

        try {
            const data = await lib.getCached(context, '/properties/options');
            const items = (data.data || []).map(item => ({ id: item.id, title: (item.attributes || {}).title }));
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(item => ({ label: item.title || item.id, value: item.id }));
    }
};
