'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { isSource } = context.properties;
        try {
            const data = await lib.callEndpointCached(context, '/message-streams', {
                MessageStreamType: 'All',
                IncludeArchivedStreams: false
            });
            // Inbound streams receive mail; nothing here sends through them or watches them.
            const items = (data.MessageStreams || []).filter(stream => stream.MessageStreamType !== 'Inbound');
            return context.sendJson({ items }, 'out');
        } catch (error) {
            if (isSource) {
                // A dropdown shows nothing rather than an error popup; the input still takes a typed value.
                await context.log({ step: 'list-message-streams-failed', message: error.message });
                return context.sendJson({ items: [] }, 'out');
            }
            throw error;
        }
    },

    toSelectArray({ items }) {

        return (items || []).map(stream => ({
            label: `${stream.Name} (${stream.ID})`,
            value: stream.ID
        }));
    }
};
