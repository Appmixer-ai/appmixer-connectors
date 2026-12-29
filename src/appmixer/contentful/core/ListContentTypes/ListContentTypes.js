'use strict';

const lib = require('../../lib');

// GET /spaces/{space_id}/environments/{environment_id}/content_types
// Private source of the Content Type pickers: one page of content types of an environment.
// Picker calls (isSource) are cached and answer an empty list instead of an error.
module.exports = {

    async receive(context) {

        try {
            const envId = lib.environmentId(context, context.messages.in.content.environmentId);
            const path = '/environments/' + envId + '/content_types';
            const params = { order: 'name' };
            const { items } = context.properties.isSource
                ? await lib.listPageCached(context, path, params)
                : await lib.listPage(context, path, params);
            const result = items.map(item => ({ id: item.sys.id, name: item.name || item.sys.id }));
            return context.sendJson({ result, count: result.length }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                await context.log({ step: 'content types picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items.map(item => ({ label: item.name + ' (' + item.id + ')', value: item.id }));
    }
};
