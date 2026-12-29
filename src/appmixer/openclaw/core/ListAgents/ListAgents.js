'use strict';

const lib = require('../../lib');

// A private dynamic source for agent fields: the agents of GET /plugins/flow-bridge/info, cached.
module.exports = {

    async receive(context) {

        try {
            const { agents } = await lib.getInfo(context);
            const items = agents.filter(id => typeof id === 'string' && id).map(id => ({ id, name: id }));
            return context.sendJson({ items }, 'out');
        } catch (error) {
            if (context.properties.isSource) {
                // An empty dropdown, and the field still takes a typed value
                return context.sendJson({ items: [] }, 'out');
            }
            throw error;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(item => ({ label: item.name || item.id, value: item.id }));
    }
};
