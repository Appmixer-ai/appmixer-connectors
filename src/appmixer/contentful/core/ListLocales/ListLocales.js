'use strict';

const lib = require('../../lib');

// GET /spaces/{space_id}/environments/{environment_id}/locales
// Private source of the Locale pickers: the locales of an environment.
// Picker calls (isSource) are cached and answer an empty list instead of an error.
module.exports = {

    async receive(context) {

        try {
            const envId = lib.environmentId(context, context.messages.in.content.environmentId);
            const path = '/environments/' + envId + '/locales';
            const { items } = context.properties.isSource
                ? await lib.listPageCached(context, path)
                : await lib.listPage(context, path);
            const result = items.map(item => ({
                code: item.code,
                name: item.name || item.code,
                default: !!item.default
            }));
            return context.sendJson({ result, count: result.length }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                await context.log({ step: 'locales picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items.map(item => ({
            label: item.name + ' (' + item.code + ')' + (item.default ? ' - default' : ''),
            value: item.code
        }));
    }
};
