'use strict';

const lib = require('../../lib');

// The output contract of ONE item. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['acs_entrance_id', 'acs_system_id', 'connected_account_id', 'display_name', 'created_at', 'space_ids', 'errors', 'warnings'],
    properties: {
        acs_entrance_id: {
            type: 'string',
            title: 'Entrance ID',
            example: 'f74e4879-5991-4e2f-a368-888983dcfbfc'
        },
        acs_system_id: {
            type: 'string',
            title: 'ACS System ID',
            example: 'c359cba2-8ef2-47fc-bee0-1c7c2a886339'
        },
        connected_account_id: {
            type: 'string',
            title: 'Connected Account ID',
            example: 'a0b4c8e2-6f1d-4b7a-9c3e-2d5f8a1b0c4e'
        },
        display_name: {
            type: 'string',
            title: 'Display Name',
            example: 'Room 204'
        },
        created_at: {
            type: 'string',
            format: 'date-time',
            title: 'Created At',
            example: '2026-11-30T08:55:10.000Z'
        },
        space_ids: {
            type: 'array',
            title: 'Space IDs',
            items: {
                type: 'string'
            },
            example: ['5afeb047-3277-4102-b8c4-99edf05b91d2']
        },
        can_unlock_with_code: {
            type: 'boolean',
            title: 'Can Unlock With Code',
            example: true
        },
        can_unlock_with_card: {
            type: 'boolean',
            title: 'Can Unlock With Card',
            example: true
        },
        can_unlock_with_mobile_key: {
            type: 'boolean',
            title: 'Can Unlock With Mobile Key',
            example: true
        },
        can_unlock_with_cloud_key: {
            type: 'boolean',
            title: 'Can Unlock With Cloud Key',
            example: false
        },
        can_belong_to_reservation: {
            type: 'boolean',
            title: 'Can Belong To Reservation',
            example: true
        },
        is_locked: {
            type: 'boolean',
            title: 'Is Locked',
            example: true
        },
        errors: {
            type: 'array',
            title: 'Errors',
            items: {
                type: 'object',
                properties: {
                    error_code: {
                        type: 'string',
                        title: 'Error Code',
                        example: 'failed_to_issue'
                    },
                    message: {
                        type: 'string',
                        title: 'Message',
                        example: 'Seam could not issue the access method before the access grant started.'
                    }
                }
            },
            example: []
        },
        warnings: {
            type: 'array',
            title: 'Warnings',
            items: {
                type: 'object',
                properties: {
                    warning_code: {
                        type: 'string',
                        title: 'Warning Code',
                        example: 'requested_code_unavailable'
                    },
                    message: {
                        type: 'string',
                        title: 'Message',
                        example: 'The requested PIN code is already in use on the lock.'
                    }
                }
            },
            example: []
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { search, acsSystemId, spaceId, connectedAccountId, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Entrances',
                value: 'result'
            });
        }

        // One request with a page of 500; Find does not page further.
        const body = await lib.request(context, '/acs/entrances/list', lib.compact({
            search: search,
            acs_system_id: acsSystemId,
            space_id: spaceId,
            connected_account_id: connectedAccountId,
            limit: 500
        }));

        const records = body.acs_entrances || [];
        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
