'use strict';

const lib = require('../../lib');

// The output contract of ONE item. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['access_grant_id', 'workspace_id', 'user_identity_id', 'display_name', 'starts_at', 'created_at', 'display_status', 'access_method_ids', 'space_ids', 'requested_access_methods', 'errors', 'warnings'],
    properties: {
        access_grant_id: {
            type: 'string',
            title: 'Access Grant ID',
            example: '704eadf0-a0a2-4715-b0e1-2f002dc1b6e0'
        },
        access_grant_key: {
            type: 'string',
            title: 'Access Grant Key',
            example: 'booking-48213-room-204'
        },
        name: {
            type: 'string',
            title: 'Name',
            example: 'Room 204 - Jane Doe'
        },
        display_name: {
            type: 'string',
            title: 'Display Name',
            example: 'Room 204 - Jane Doe'
        },
        user_identity_id: {
            type: 'string',
            title: 'User Identity ID',
            example: '43947360-cdc8-4db6-8b22-e079416d1d8b'
        },
        reservation_key: {
            type: 'string',
            title: 'Reservation Key',
            example: 'RES-48213'
        },
        starts_at: {
            type: 'string',
            format: 'date-time',
            title: 'Starts At',
            example: '2026-12-01T15:00:00.000Z'
        },
        ends_at: {
            type: 'string',
            format: 'date-time',
            title: 'Ends At',
            example: '2026-12-04T11:00:00.000Z'
        },
        created_at: {
            type: 'string',
            format: 'date-time',
            title: 'Created At',
            example: '2026-11-30T09:12:44.000Z'
        },
        display_status: {
            type: 'string',
            title: 'Display Status',
            example: 'Active'
        },
        instant_key_url: {
            type: 'string',
            title: 'Instant Key URL',
            example: 'https://ik.seam.co/ABCXYZ'
        },
        access_method_ids: {
            type: 'array',
            title: 'Access Method IDs',
            items: {
                type: 'string'
            },
            example: ['a4f7c8b1-23d9-4c4e-9e57-6b1f0c2d8e31']
        },
        space_ids: {
            type: 'array',
            title: 'Space IDs',
            items: {
                type: 'string'
            },
            example: ['5afeb047-3277-4102-b8c4-99edf05b91d2']
        },
        requested_access_methods: {
            type: 'array',
            title: 'Requested Access Methods',
            items: {
                type: 'object',
                properties: {
                    mode: {
                        type: 'string',
                        title: 'Mode',
                        example: 'code'
                    },
                    code: {
                        type: 'string',
                        title: 'Code',
                        example: '4829'
                    },
                    display_name: {
                        type: 'string',
                        title: 'Display Name',
                        example: 'PIN Code'
                    },
                    created_access_method_ids: {
                        type: 'array',
                        title: 'Created Access Method IDs',
                        items: {
                            type: 'string'
                        },
                        example: ['a4f7c8b1-23d9-4c4e-9e57-6b1f0c2d8e31']
                    }
                }
            },
            example: [
                {
                    mode: 'code',
                    display_name: 'PIN Code',
                    created_access_method_ids: ['a4f7c8b1-23d9-4c4e-9e57-6b1f0c2d8e31']
                }
            ]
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

        const {
            reservationKey,
            accessGrantKey,
            userIdentityId,
            deviceId,
            entranceId,
            spaceId,
            search,
            outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Access Grants',
                value: 'result'
            });
        }

        // One request with a page of 500; Find does not page further.
        const body = await lib.request(context, '/access_grants/list', lib.compact({
            reservation_key: reservationKey,
            access_grant_key: accessGrantKey,
            user_identity_id: userIdentityId,
            device_id: deviceId,
            acs_entrance_id: entranceId,
            space_id: spaceId,
            search: search,
            limit: 500
        }));

        const records = body.access_grants || [];
        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
