'use strict';

const lib = require('../../lib');

// GET /api/v1/custom-reports - https://documentation.bamboohr.com/reference/list-reports
// Private source of the pickers: one request. Picker calls (isSource) are cached and answer an
// empty list instead of an error.
module.exports = {

    async receive(context) {

        const { isSource } = context.properties;
        try {
            const data = isSource
                ? await lib.getCached(context, '/api/v1/custom-reports', { page: 1, page_size: 1000 })
                : (await lib.request(context, { path: '/api/v1/custom-reports', params: { page: 1, page_size: 1000 } })).data;
            const items = (data && Array.isArray(data.reports) ? data.reports : []);
            return context.sendJson({ result: items, count: items.length }, 'out');
        } catch (err) {
            if (isSource) {
                await context.log({ step: 'ListCustomReports picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items.map(item => ({ label: item.name, value: String(item.id) }));
    }
};
