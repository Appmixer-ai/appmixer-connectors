'use strict';

const lib = require('../../lib');

// The output contract of ONE item. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['space_id', 'workspace_id', 'name', 'display_name', 'created_at', 'device_count', 'acs_entrance_count'],
    properties: {
        space_id: {
            type: 'string',
            title: 'Space ID',
            example: '5afeb047-3277-4102-b8c4-99edf05b91d2'
        },
        space_key: {
            type: 'string',
            title: 'Space Key',
            example: 'room-204'
        },
        name: {
            type: 'string',
            title: 'Name',
            example: 'Room 204'
        },
        display_name: {
            type: 'string',
            title: 'Display Name',
            example: 'Room 204'
        },
        customer_key: {
            type: 'string',
            title: 'Customer Key',
            example: 'hotel-prague-01'
        },
        device_count: {
            type: 'number',
            title: 'Device Count',
            example: 1
        },
        acs_entrance_count: {
            type: 'number',
            title: 'Entrance Count',
            example: 2
        },
        created_at: {
            type: 'string',
            format: 'date-time',
            title: 'Created At',
            example: '2026-11-30T08:55:10.000Z'
        },
        workspace_id: {
            type: 'string',
            title: 'Workspace ID',
            example: '398d80b7-3f96-47c2-b85a-6f8ba21d07be'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { search, spaceKey, connectedAccountId, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Spaces',
                value: 'result'
            });
        }

        // One request with a page of 500; Find does not page further.
        const body = await lib.request(context, '/spaces/list', lib.compact({
            search: search,
            space_key: spaceKey,
            connected_account_id: connectedAccountId,
            limit: 500
        }));

        const records = body.spaces || [];
        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
