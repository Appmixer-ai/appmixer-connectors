'use strict';

const lib = require('../../lib');

// A private dynamic source for rate plan fields. Without a property there is nothing to list.
module.exports = {

    async receive(context) {

        const { propertyId, roomTypeId } = context.messages.in.content;
        try {
            if (!propertyId) {
                return context.sendJson({ items: [] }, 'out');
            }
            const params = { 'filter[property_id]': propertyId };
            if (roomTypeId) {
                params['filter[room_type_id]'] = roomTypeId;
            }
            const data = await lib.getCached(context, '/rate_plans/options', params);
            const items = (data.data || []).map(item => {
                const attributes = item.attributes || {};
                const occupancy = attributes.occupancy ? ' (' + attributes.occupancy + ' guests)' : '';
                return { id: item.id, title: (attributes.title || item.id) + occupancy };
            });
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
