'use strict';

const lib = require('../../lib');

// The output contract of ONE index, as GET /1/indexes lists it.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['name', 'createdAt', 'updatedAt', 'entries', 'dataSize', 'fileSize', 'lastBuildTimeS', 'numberOfPendingTasks', 'pendingTask'],
    properties: {
        name: { type: 'string', title: 'Index Name', example: 'products' },
        createdAt: { type: 'string', format: 'date-time', title: 'Created At', example: '2026-12-01T10:00:00.000Z' },
        updatedAt: { type: 'string', format: 'date-time', title: 'Updated At', example: '2026-12-12T09:15:00.000Z' },
        entries: { type: 'integer', title: 'Records', example: 1250 },
        dataSize: { type: 'integer', title: 'Data Size (Bytes)', example: 482133 },
        fileSize: { type: 'integer', title: 'File Size (Bytes)', example: 1209344 },
        lastBuildTimeS: { type: 'integer', title: 'Last Build Time (Seconds)', example: 1 },
        numberOfPendingTasks: { type: 'integer', title: 'Pending Tasks', example: 0 },
        pendingTask: { type: 'boolean', title: 'Has Pending Task', example: false },
        primary: { type: 'string', title: 'Primary Index', example: 'products' },
        replicas: { type: 'array', title: 'Replicas', items: { type: 'string' }, example: ['products_price_asc'] }
    }
};

// GET /1/indexes returns 100 indices a page by default; the reference documents no maximum, so the
// component reads the first page at that size.
const PAGE_SIZE = 100;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { nameContains, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Indices', value: 'result' });
        }

        const { data } = await lib.apiRequest(context, {
            path: '/1/indexes',
            params: { page: 0, hitsPerPage: PAGE_SIZE }
        });

        const needle = nameContains ? String(nameContains).toLowerCase() : '';
        const records = (data.items || [])
            .filter(item => !needle || String(item.name || '').toLowerCase().includes(needle))
            .map(item => {
                // eslint-disable-next-line no-unused-vars
                const { abTest, sourceABTest, virtual, ...index } = item;
                return index;
            });
        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
