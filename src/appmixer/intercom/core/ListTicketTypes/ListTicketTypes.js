'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const isSource = context.properties.isSource === true;

        try {
            // https://developers.intercom.com/docs/references/rest-api/api.intercom.io/ticket-types/listtickettypes
            const data = isSource
                ? await lib.callEndpointCached(context, '/ticket_types')
                : await lib.apiRequest(context, { path: '/ticket_types' });

            const result = (data.data || [])
                .filter(ticketType => !ticketType.archived)
                .map(ticketType => ({
                    id: String(ticketType.id),
                    name: ticketType.name,
                    category: ticketType.category
                }));

            return context.sendJson({ result }, 'out');
        } catch (err) {
            if (isSource) {
                // A failing dropdown must not block the inspector; the ID can still be typed in.
                return context.sendJson({ result: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ result }) {

        return (result || []).map(ticketType => ({
            label: ticketType.category ? `${ticketType.name} (${ticketType.category})` : ticketType.name,
            value: ticketType.id
        }));
    }
};
