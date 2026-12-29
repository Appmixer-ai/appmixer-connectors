'use strict';

const lib = require('../../lib');

// The output contract of ONE space. Exported because the out port is dynamic.
// Must be declared above module.exports.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'key', 'name', 'type', 'status'],
    properties: {
        id: { type: 'string', title: 'Space ID', example: '98306' },
        key: { type: 'string', title: 'Key', example: 'ENG' },
        name: { type: 'string', title: 'Name', example: 'Engineering' },
        type: { type: 'string', title: 'Type', example: 'global' },
        status: { type: 'string', title: 'Status', example: 'current' },
        authorId: { type: 'string', title: 'Author ID', example: '5b10ac8d82e05b22cc7d4ef5' },
        createdAt: { type: 'string', title: 'Created At', example: '2026-01-12T08:00:00.000Z', format: 'date-time' },
        homepageId: { type: 'string', title: 'Homepage ID', example: '98410' },
        description: { type: 'string', title: 'Description', example: 'Engineering team space' },
        webUrl: { type: 'string', title: 'Web URL', example: 'https://acme.atlassian.net/wiki/spaces/ENG' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { keys, type, status, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Spaces', value: 'result' });
        }

        // One request with the API maximum (250). https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-space/#api-spaces-get
        const { items } = await lib.listSpaces(context, { keys, type, status });

        if (items.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: items });
    }
};
