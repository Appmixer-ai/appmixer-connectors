'use strict';

const lib = require('../../lib');

// GET /api/v1/meta/time_off/types - https://documentation.bamboohr.com/reference/list-time-off-types
// Private source of the pickers: one request. Picker calls (isSource) are cached and answer an
// empty list instead of an error.
module.exports = {

    async receive(context) {

        const { isSource } = context.properties;
        try {
            const data = isSource
                ? await lib.getCached(context, '/api/v1/meta/time_off/types', undefined)
                : (await lib.request(context, { path: '/api/v1/meta/time_off/types', params: undefined })).data;
            const items = (data && Array.isArray(data.timeOffTypes) ? data.timeOffTypes : [])
                .map(type => ({ id: String(type.id), name: type.name, units: type.units }));
            return context.sendJson({ result: items, count: items.length }, 'out');
        } catch (err) {
            if (isSource) {
                await context.log({ step: 'ListTimeOffTypes picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items.map(item => ({ label: `${item.name} (${item.units})`, value: item.id }));
    }
};
