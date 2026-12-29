'use strict';

const lib = require('../../lib');

// GET /docs/{docId}/tables - private source of the table pickers: one page of up to 100 tables and views.
// Picker calls (isSource) are cached and answer an empty list instead of an error.
module.exports = {

    async receive(context) {

        const { docId } = context.messages.in.content;
        try {
            if (!docId) {
                if (context.properties.isSource) {
                    return context.sendJson({ items: [] }, 'out');
                }
                throw new context.CancelError('Doc is required!');
            }
            const path = '/docs/' + lib.segment(context, docId, 'Doc') + '/tables';
            const { items } = context.properties.isSource
                ? await lib.listPageCached(context, path)
                : await lib.listPage(context, path);
            return context.sendJson({
                items: items.map(table => ({ id: table.id, name: table.name, tableType: table.tableType }))
            }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                await context.log({ step: 'tables picker source failed', error: err.message });
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const items = (msg && msg.items) || [];
        return items.map(item => ({
            label: item.tableType && item.tableType !== 'table' ? item.name + ' (' + item.tableType + ')' : item.name,
            value: item.id
        }));
    }
};
