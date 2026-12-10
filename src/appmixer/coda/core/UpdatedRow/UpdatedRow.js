'use strict';

const lib = require('../../lib');

// Polling trigger on GET /docs/{docId}/tables/{tableIdOrName}/rows with the sync token of the endpoint
// (https://coda.io/developers/apis/v1#operation/listRows): the first ticks record the table, later ticks
// read only the rows changed since and emit the edited ones (lib.tickRows).
module.exports = {

    async tick(context) {

        if (!context.properties.tableId) {
            throw new context.CancelError('Table is required!');
        }

        let lock;
        try {
            lock = await context.lock(context.componentId, { ttl: 5 * 60 * 1000, maxRetryCount: 0 });
        } catch (err) {
            // The previous tick is still reading the table.
            return;
        }
        try {
            await lib.tickRows(context, 'updated');
        } finally {
            await lock.unlock();
        }
    },

    // Flow Test Mode: one real row of the configured table, read the way tick() reads rows.
    async test(context) {

        const row = await lib.fetchExampleRow(context);
        if (!row) {
            throw new context.CancelError('The table has no rows yet. Add a row and test again.');
        }
        return context.sendJson(row, 'out');
    }
};
