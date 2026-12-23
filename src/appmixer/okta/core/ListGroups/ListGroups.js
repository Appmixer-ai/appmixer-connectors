'use strict';

const lib = require('../../lib');

// GET /api/v1/groups - https://developer.okta.com/docs/api/openapi/okta-management/management/tags/group/other/listgroups
// Private source of the groups pickers: one page of up to 200 items.
// Picker calls (isSource) are cached and answer an empty list instead of an error.
module.exports = {

    async receive(context) {

        const params = { limit: lib.PAGE_SIZE };
        try {
            const { items } = context.properties.isSource
                ? await lib.listPageCached(context, '/api/v1/groups', params)
                : await lib.listPage(context, '/api/v1/groups', params);
            const result = items.map(group => ({ id: group.id, type: group.type, name: (group.profile || {}).name }));
            return context.sendJson({ result, count: result.length }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                await context.log({ step: 'groups picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items.map(item => ({ label: item.name || item.id, value: item.id }));
    }
};
