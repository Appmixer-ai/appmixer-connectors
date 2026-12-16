'use strict';

const lib = require('../../lib');

// A private dynamic source: one cached request, errors suppressed in the inspector.
module.exports = {

    async receive(context) {

        try {
            const body = await lib.callEndpointCached(context, '/devices/list', { limit: 500 });
            const items = (body.devices || []).map(item => ({
                device_id: item.device_id,
                display_name: item.display_name,
                device_type: item.device_type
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
            label: item.display_name + ' (' + item.device_type + ')',
            value: item.device_id
        }));
    }
};
