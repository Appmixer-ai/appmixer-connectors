'use strict';

const lib = require('../../lib');

// A private dynamic source: one cached request of 100 sequences, errors suppressed in the inspector.
module.exports = {

    async receive(context) {

        try {
            const body = await lib.callEndpointCached(context, '/campaigns', { limit: 100 });
            const items = ((body.data && body.data.campaigns) || []).map(item => ({
                id: item.id,
                name: item.name,
                started: item.started,
                archived: item.archived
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

        return (items || []).map(item => {
            let label = item.name;
            if (item.archived) {
                label += ' (archived)';
            } else if (!item.started) {
                label += ' (draft)';
            }
            return { label, value: String(item.id) };
        });
    }
};
