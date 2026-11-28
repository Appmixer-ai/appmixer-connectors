'use strict';

const lib = require('../../lib');

// GET /spaces/{space_id}/environments
// Private source of the Environment pickers: one page of environments of the connected space.
// Picker calls (isSource) are cached and answer an empty list instead of an error.
module.exports = {

    async receive(context) {

        try {
            const { items } = context.properties.isSource
                ? await lib.listPageCached(context, '/environments')
                : await lib.listPage(context, '/environments');
            const result = items.map(item => ({ id: item.sys.id, name: item.name || item.sys.id }));
            return context.sendJson({ result, count: result.length }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                await context.log({ step: 'environments picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.result) || [];
        return items.map(item => ({ label: item.name === item.id ? item.id : item.name + ' (' + item.id + ')', value: item.id }));
    }
};
