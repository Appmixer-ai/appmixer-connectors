'use strict';

const lib = require('../../lib');

// GET /api/v1/custom-reports/{id} allows up to 1000 rows per page.
const PAGE_SIZE = 1000;

module.exports = {

    async receive(context) {

        const { reportId } = context.messages.in.content;
        if (reportId === undefined || reportId === null || reportId === '') {
            throw new context.CancelError('Report is required!');
        }
        const id = lib.requireId(context, reportId, 'Report');

        const { data } = await lib.request(context, {
            path: `/api/v1/custom-reports/${id}`,
            params: { page: 1, page_size: PAGE_SIZE }
        });
        const rows = data && Array.isArray(data.data) ? data.data : [];
        const fields = (data && Array.isArray(data.fields) ? data.fields : [])
            .map(field => lib.withoutNulls({ name: field.name, label: field.label }));
        const pagination = (data && data.pagination) || {};
        const total = Number(pagination.total_records);
        const totalRecords = Number.isFinite(total) ? total : rows.length;

        return context.sendJson({ rows, fields, count: rows.length, totalRecords }, 'out');
    }
};
