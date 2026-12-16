'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = lib.BUCKET_SCHEMA;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { projectId, prefix, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Buckets',
                value: 'result'
            });
        }

        if (!projectId) {
            throw new context.CancelError('Project ID is required!');
        }

        const params = { project: projectId, maxResults: lib.PAGE_SIZE };
        if (prefix) {
            params.prefix = prefix;
        }

        const data = await lib.request(context, { path: '/b', params });
        const buckets = data?.items || [];

        if (buckets.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: buckets });
    }
};
