'use strict';

const lib = require('../../lib');

// GET /docs/{docId}/tables/{tableIdOrName}/columns - private source of the column pickers: one page of up to
// 100 columns. Picker calls (isSource) are cached and answer an empty list instead of an error.
module.exports = {

    async receive(context) {

        const { docId, tableId } = context.messages.in.content;
        try {
            if (!docId || !tableId) {
                if (context.properties.isSource) {
                    return context.sendJson({ items: [] }, 'out');
                }
                throw new context.CancelError(!docId ? 'Doc is required!' : 'Table is required!');
            }
            const path = '/docs/' + lib.segment(context, docId, 'Doc') + '/tables/' + lib.segment(context, tableId, 'Table') + '/columns';
            const { items } = context.properties.isSource
                ? await lib.listPageCached(context, path)
                : await lib.listPage(context, path);
            return context.sendJson({ items: items.map(column => ({ id: column.id, name: column.name })) }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                await context.log({ step: 'columns picker source failed', error: err.message });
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
