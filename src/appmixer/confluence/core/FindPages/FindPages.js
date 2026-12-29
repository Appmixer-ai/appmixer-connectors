'use strict';

const lib = require('../../lib');

// The output contract of ONE page. Exported because the out port is dynamic.
// Must be declared above module.exports.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'title', 'status', 'spaceId', 'createdAt', 'version'],
    properties: {
        id: { type: 'string', title: 'Page ID', example: '557060' },
        title: { type: 'string', title: 'Title', example: 'Q3 Planning' },
        status: { type: 'string', title: 'Status', example: 'current' },
        spaceId: { type: 'string', title: 'Space ID', example: '98306' },
        parentId: { type: 'string', title: 'Parent ID', example: '98410' },
        parentType: { type: 'string', title: 'Parent Type', example: 'page' },
        authorId: { type: 'string', title: 'Author ID', example: '5b10ac8d82e05b22cc7d4ef5' },
        ownerId: { type: 'string', title: 'Owner ID', example: '5b10ac8d82e05b22cc7d4ef5' },
        createdAt: { type: 'string', title: 'Created At', example: '2026-11-27T10:15:30.000Z', format: 'date-time' },
        version: {
            type: 'object',
            title: 'Version',
            required: ['number', 'createdAt'],
            properties: {
                number: { type: 'integer', title: 'Version.Number', example: 1 },
                createdAt: {
                    type: 'string',
                    title: 'Version.Created At',
                    example: '2026-11-27T10:15:30.000Z',
                    format: 'date-time'
                },
                message: { type: 'string', title: 'Version.Message', example: 'Initial draft' },
                authorId: { type: 'string', title: 'Version.Author ID', example: '5b10ac8d82e05b22cc7d4ef5' },
                minorEdit: { type: 'boolean', title: 'Version.Minor Edit', example: false }
            }
        },
        body: { type: 'string', title: 'Body', example: '<p>Agenda for the Q3 planning meeting.</p>' },
        bodyFormat: { type: 'string', title: 'Body Format', example: 'storage' },
        webUrl: {
            type: 'string',
            title: 'Web URL',
            example: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/557060/Q3+Planning'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { spaceId, title, status, sort = '-created-date', outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Pages', value: 'result' });
        }

        // One request with the API maximum (250). https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/#api-pages-get
        const { items } = await lib.listPages(context, { spaceId, title, status, sort });

        if (items.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: items });
    }
};
