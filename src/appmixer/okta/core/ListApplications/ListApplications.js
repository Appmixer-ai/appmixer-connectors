'use strict';

const lib = require('../../lib');

// GET /api/v1/apps - https://developer.okta.com/docs/api/openapi/okta-management/management/tags/application/other/listapplications
// Private source of the applications pickers: one page of up to 200 items.
// Picker calls (isSource) are cached and answer an empty list instead of an error.
module.exports = {

    async receive(context) {

        const params = { limit: lib.PAGE_SIZE, filter: 'status eq "ACTIVE"' };
        try {
            const { items } = context.properties.isSource
                ? await lib.listPageCached(context, '/api/v1/apps', params)
                : await lib.listPage(context, '/api/v1/apps', params);
            const result = items.map(app => ({ id: app.id, name: app.name, label: app.label }));
            return context.sendJson({ result, count: result.length }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                await context.log({ step: 'applications picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items.map(item => ({ label: item.label || item.name || item.id, value: item.id }));
    }
};
