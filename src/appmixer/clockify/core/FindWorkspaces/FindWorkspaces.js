'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'name'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Workspace ID',
            example: '64a687e29ae1f428e7ebe303'
        },
        name: {
            type: 'string',
            title: 'Name',
            example: 'Acme Team'
        },
        imageUrl: {
            type: 'string',
            title: 'Image URL',
            example: 'https://img.clockify.me/workspace-image.png'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { roles, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Workspaces', value: 'result' });
        }

        // GET /v1/workspaces is not paginated: it returns every workspace of the user.
        const params = { roles: roles ? lib.normalizeMultiselectInput(roles, context, 'Roles') : undefined };
        const { data } = await lib.apiRequest(context, { path: '/v1/workspaces', params });
        const records = (Array.isArray(data) ? data : []).map(workspace => ({
            id: workspace.id,
            name: workspace.name,
            imageUrl: workspace.imageUrl
        }));

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
