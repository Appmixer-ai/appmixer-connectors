'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'name',
        'planId',
        'etag'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Bucket ID',
            example: 'hsOf2dhOJkqyYYZEtdzDe2QAIUCR'
        },
        name: {
            type: 'string',
            title: 'Name',
            example: 'To do'
        },
        planId: {
            type: 'string',
            title: 'Plan ID',
            example: 'xqQg5FS2LkCp935s-FIFm2QAFkHM'
        },
        orderHint: {
            type: 'string',
            title: 'Order Hint',
            example: '85752723360752+'
        },
        etag: {
            type: 'string',
            title: 'ETag',
            example: 'W/"JzEtVGFzayAgQEBAQEBAQEBAQEBAQEBAWCc="'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { planId, name, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Buckets', value: 'result' });
        }

        if (!planId) {
            throw new context.CancelError('Plan is required!');
        }

        let buckets = (await lib.listPage(context, `/planner/plans/${encodeURIComponent(planId)}/buckets`))
            .map(lib.mapEntity);

        if (name) {
            const needle = name.toLowerCase();
            buckets = buckets.filter(bucket => (bucket.name || '').toLowerCase().includes(needle));
        }

        if (buckets.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: buckets.slice(0, lib.MAX_FIND_RESULTS) });
    }
};
