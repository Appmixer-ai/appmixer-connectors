'use strict';

const lib = require('../../lib');

// POST /api/v2/datasets/employee/data allows up to 1000 rows per page.
const PAGE_SIZE = 1000;

module.exports = {

    async receive(context) {

        const { fields, filter, orderBy } = context.messages.in.content;
        const fieldList = fields ? lib.normalizeMultiselectInput(fields, context, 'Fields') : [];
        if (!fieldList.length) {
            throw new context.CancelError('Fields is required!');
        }

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/api/v2/datasets/employee/data',
            data: lib.compact({ fields: fieldList, filter, orderBy, page: 1, pageSize: PAGE_SIZE })
        });
        // Each item is { fields: { name: value } }; the row is the fields object.
        const rows = (data && Array.isArray(data.data) ? data.data : [])
            .map(item => (item && item.fields && typeof item.fields === 'object' ? item.fields : item));
        const meta = (data && data.meta) || {};
        const totalItems = Number.isFinite(Number(meta.totalItems)) ? Number(meta.totalItems) : rows.length;

        return context.sendJson({ rows, count: rows.length, totalItems }, 'out');
    }
};
