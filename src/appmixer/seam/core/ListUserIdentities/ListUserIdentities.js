'use strict';

const lib = require('../../lib');

// A private dynamic source: one cached request, errors suppressed in the inspector.
module.exports = {

    async receive(context) {

        try {
            const body = await lib.callEndpointCached(context, '/user_identities/list', { limit: 500 });
            const items = (body.user_identities || []).map(item => ({
                user_identity_id: item.user_identity_id,
                display_name: item.display_name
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
            value: item.user_identity_id
        }));
    }
};
