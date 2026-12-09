'use strict';

const lib = require('../../lib');

// GET /api/v1/webhooks/monitor_fields - https://documentation.bamboohr.com/reference/list-monitor-fields
// Private source of the pickers: one request. Picker calls (isSource) are cached and answer an
// empty list instead of an error.
module.exports = {

    async receive(context) {

        const { isSource } = context.properties;
        try {
            const data = isSource
                ? await lib.getCached(context, '/api/v1/webhooks/monitor_fields', undefined)
                : (await lib.request(context, { path: '/api/v1/webhooks/monitor_fields', params: undefined })).data;
            const items = (data && Array.isArray(data.fields) ? data.fields : []).map(lib.withoutNulls);
            return context.sendJson({ result: items, count: items.length }, 'out');
        } catch (err) {
            if (isSource) {
                await context.log({ step: 'ListMonitorFields picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items.map(item => ({ label: item.name, value: item.alias || item.id }));
    }
};
