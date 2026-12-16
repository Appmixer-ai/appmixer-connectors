'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['name', 'path', 'external_id'],
    properties: {
        name: {
            type: 'string',
            title: 'Name',
            example: 'summer'
        },
        path: {
            type: 'string',
            title: 'Path',
            example: 'products/summer'
        },
        external_id: {
            type: 'string',
            title: 'Folder ID',
            example: 'c827a481780998f26ebda3f13559c1ac86'
        },
        created_at: {
            type: 'string',
            format: 'date-time',
            title: 'Created At',
            example: '2024-12-16T11:17:31+00:00'
        }
    }
};

const toFolder = (folder) => ({
    name: folder.name,
    path: folder.path,
    external_id: folder.external_id,
    created_at: folder.created_at
});

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { name, path, expression, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Folders', value: 'result' });
        }

        // Admin API: GET /folders/search, one page with the API's maximum of 500, newest first.
        // https://cloudinary.com/documentation/admin_api_folders
        const params = { max_results: 500 };
        const query = lib.joinExpression([
            expression,
            name ? 'name:' + lib.quoteExpressionValue(name) : '',
            path ? 'path=' + lib.quoteExpressionValue(String(path).replace(/^\/+|\/+$/g, '')) : ''
        ]);
        if (query) {
            params.expression = query;
        }
        const { data } = await lib.apiRequest(context, { path: '/folders/search', params });
        const records = ((data && data.folders) || []).map(toFolder);

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
