'use strict';

const lib = require('../../lib');

// The output contract of one file of GET /api/v1/employees/{id}/files/view, flattened with its
// category (the dynamic out port).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'name', 'categoryId'],
    properties: {
        id: { type: 'string', title: 'File ID', example: '412' },
        name: { type: 'string', title: 'Name', example: 'Offer letter' },
        originalFileName: { type: 'string', title: 'Original File Name', example: 'offer-letter.pdf' },
        size: { type: 'integer', title: 'Size', example: 48213 },
        dateCreated: { type: 'string', title: 'Date Created', example: '2026-11-30 14:03:12' },
        createdBy: { type: 'string', title: 'Created By', example: 'Daniel Nguyen' },
        shareWithEmployee: { type: 'string', title: 'Shared With Employee', example: 'yes' },
        categoryId: { type: 'string', title: 'Category ID', example: '13' },
        categoryName: { type: 'string', title: 'Category Name', example: 'Signed Documents' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { employeeId, categoryId, name, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Files', value: 'result' });
        }

        if (employeeId === undefined || employeeId === null || employeeId === '') {
            throw new context.CancelError('Employee ID is required!');
        }
        const id = lib.requireId(context, employeeId, 'Employee ID');
        const category = categoryId ? lib.requireId(context, categoryId, 'Category ID') : undefined;

        let data;
        try {
            ({ data } = await lib.request(context, { path: `/api/v1/employees/${id}/files/view` }));
        } catch (err) {
            // 404 also means "the employee has no file categories": an empty result, not an error.
            if (/returned 404/.test(err.message)) {
                return context.sendJson({}, 'notFound');
            }
            throw err;
        }

        const needle = name ? String(name).toLowerCase() : '';
        const files = [];
        for (const cat of (data && Array.isArray(data.categories) ? data.categories : [])) {
            if (category && String(cat.id) !== category) {
                continue;
            }
            for (const file of (Array.isArray(cat.files) ? cat.files : [])) {
                const fileName = [file.name, file.originalFileName].filter(Boolean).join(' ').toLowerCase();
                if (needle && !fileName.includes(needle)) {
                    continue;
                }
                files.push(lib.withoutNulls({
                    ...file,
                    id: file.id !== undefined && file.id !== null ? String(file.id) : undefined,
                    size: file.size !== undefined && file.size !== null && file.size !== '' ? Number(file.size) : undefined,
                    categoryId: String(cat.id),
                    categoryName: cat.name
                }));
            }
        }

        if (files.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: files });
    }
};
