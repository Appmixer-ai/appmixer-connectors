'use strict';

const lib = require('../../lib');

// A private dynamic source for room type fields. Without a property there is nothing to list.
module.exports = {

    async receive(context) {

        const { propertyId } = context.messages.in.content;
        try {
            if (!propertyId) {
                return context.sendJson({ items: [] }, 'out');
            }
            const data = await lib.getCached(context, '/room_types/options', { 'filter[property_id]': propertyId });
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
