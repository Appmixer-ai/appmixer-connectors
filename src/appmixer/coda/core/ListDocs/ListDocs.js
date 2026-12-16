'use strict';

const lib = require('../../lib');

// GET /docs - private source of the doc pickers: one page of up to 100 docs.
// Picker calls (isSource) are cached and answer an empty list instead of an error.
module.exports = {

    async receive(context) {

        try {
            const { items } = context.properties.isSource
                ? await lib.listPageCached(context, '/docs')
                : await lib.listPage(context, '/docs');
            return context.sendJson({ items: items.map(doc => ({ id: doc.id, name: doc.name })) }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                await context.log({ step: 'docs picker source failed', error: err.message });
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.items) || [];
        return items.map(item => ({ label: item.name, value: item.id }));
    }
};
