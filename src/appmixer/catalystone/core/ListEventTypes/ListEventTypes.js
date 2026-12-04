'use strict';

const lib = require('../../lib');

const PATH = '/webhooks/eventTypes';

// GET /webhooks/eventTypes (one response, no paging)
// Private source of the Event Types picker of New Event. Picker calls (isSource) are cached and
// answer an empty list instead of an error.
module.exports = {

    async receive(context) {

        try {
            const data = context.properties.isSource
                ? await lib.requestCached(context, PATH)
                : (await lib.request(context, { path: PATH })).data;
            const result = (data && Array.isArray(data.eventTypes) ? data.eventTypes : [])
                .map(item => ({ id: item.id, eventType: item.eventType, description: item.description }));
            return context.sendJson({ result, count: result.length }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                await context.log({ step: 'event types picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items
            .filter(item => item && item.eventType)
            .map(item => ({
                label: item.description ? `${item.eventType} (${item.description})` : item.eventType,
                value: item.eventType
            }));
    }
};
