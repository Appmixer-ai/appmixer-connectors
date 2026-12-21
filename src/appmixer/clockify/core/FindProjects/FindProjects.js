'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'name',
        'workspaceId'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Project ID',
            example: '5b641568b07987035750505e'
        },
        name: {
            type: 'string',
            title: 'Name',
            example: 'Website Redesign'
        },
        workspaceId: {
            type: 'string',
            title: 'Workspace ID',
            example: '64a687e29ae1f428e7ebe303'
        },
        clientId: {
            type: 'string',
            title: 'Client ID',
            example: '44a687e29ae1f428e7ebe305'
        },
        clientName: {
            type: 'string',
            title: 'Client Name',
            example: 'Acme Inc.'
        },
        color: {
            type: 'string',
            title: 'Color',
            example: '#03A9F4'
        },
        billable: {
            type: 'boolean',
            title: 'Billable',
            example: true
        },
        public: {
            type: 'boolean',
            title: 'Public',
            example: true
        },
        archived: {
            type: 'boolean',
            title: 'Archived',
            example: false
        },
        note: {
            type: 'string',
            title: 'Note',
            example: 'Q1 redesign of the marketing site.'
        },
        duration: {
            type: 'string',
            title: 'Duration',
            example: 'PT12H30M'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { name, clientId, archived, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Projects', value: 'result' });
        }

        const workspaceId = await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId);

        // One page; Find components do not paginate.
        const params = {
            'page-size': lib.PAGE_SIZE,
            'sort-column': 'NAME',
            'sort-order': 'ASCENDING',
            name,
            clients: clientId ? [clientId] : undefined,
            archived: lib.toOptionalBoolean(archived)
        };
        const { data } = await lib.apiRequest(context, { path: lib.workspacePath(workspaceId, 'projects'), params });
        const records = Array.isArray(data) ? data : [];

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
