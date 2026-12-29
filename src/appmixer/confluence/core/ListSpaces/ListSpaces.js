'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        // One request with the API maximum (250) — a dynamic source does not paginate.
        const url = lib.v2Url(context, '/spaces');
        const params = { limit: 250, status: 'current', sort: 'name' };
        try {
            const { data } = context.properties.isSource
                ? await lib.callEndpointCached(context, url, params)
                : await lib.request(context, { method: 'GET', url, params });
            const items = (data.results || []).map(space => ({ id: space.id, key: space.key, name: space.name }));
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(space => ({ label: `${space.name} (${space.key})`, value: space.id }));
    }
};
