'use strict';

const lib = require('../../lib');

// A private dynamic source: one cached request, errors suppressed in the inspector.
module.exports = {

    async receive(context) {

        try {
            const body = await lib.callEndpointCached(context, '/acs/encoders/list', { limit: 500 });
            const items = (body.acs_encoders || []).map(item => ({
                acs_encoder_id: item.acs_encoder_id,
                display_name: item.display_name,
                acs_system_id: item.acs_system_id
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
            label: item.display_name,
            value: item.acs_encoder_id
        }));
    }
};
