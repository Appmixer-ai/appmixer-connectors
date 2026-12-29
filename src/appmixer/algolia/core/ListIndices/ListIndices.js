'use strict';

const lib = require('../../lib');

// A private dynamic source for index fields: one cached request of the first page, errors
// suppressed in the inspector.
module.exports = {

    async receive(context) {

        try {
            const data = await lib.getCached(context, '/1/indexes', { page: 0, hitsPerPage: 100 });
            const items = (data.items || []).map(item => ({ name: item.name }));
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(item => ({ label: item.name, value: item.name }));
    }
};
