'use strict';

const lib = require('../../lib');

// GET /api/v1/meta/tables - https://documentation.bamboohr.com/reference/list-tabular-fields
// Private source of the pickers: one request. Picker calls (isSource) are cached and answer an
// empty list instead of an error.
module.exports = {

    async receive(context) {

        const { isSource } = context.properties;
        try {
            const data = isSource
                ? await lib.getCached(context, '/api/v1/meta/tables', undefined)
                : (await lib.request(context, { path: '/api/v1/meta/tables', params: undefined })).data;
            const items = (Array.isArray(data) ? data : []).filter(table => table && table.alias);
            return context.sendJson({ result: items, count: items.length }, 'out');
        } catch (err) {
            if (isSource) {
                await context.log({ step: 'ListTables picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items.map(item => ({ label: item.alias, value: item.alias }));
    }
};
