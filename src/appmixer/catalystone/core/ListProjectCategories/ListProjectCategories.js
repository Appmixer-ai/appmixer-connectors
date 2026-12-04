'use strict';

const lib = require('../../lib');

const PATH = '/projectBank/projectCategories';

// GET /projectBank/projectCategories (one response, no paging)
// Private source of the Project Category pickers. Picker calls (isSource) are cached and answer
// an empty list instead of an error.
module.exports = {

    async receive(context) {

        try {
            const data = context.properties.isSource
                ? await lib.requestCached(context, PATH)
                : (await lib.request(context, { path: PATH })).data;
            const result = data && Array.isArray(data.projectCategories) ? data.projectCategories : [];
            return context.sendJson({ result, count: result.length }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                await context.log({ step: 'project categories picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items
            .filter(item => item && item.categoryId && !item.deleted)
            .map(item => ({ label: item.name || item.categoryId, value: item.categoryId }));
    }
};
