'use strict';

const lib = require('../../lib');

// The output contract of ONE item. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['device_id', 'device_type', 'display_name', 'connected_account_id', 'workspace_id', 'created_at', 'is_managed', 'space_ids', 'errors', 'warnings'],
    properties: {
        device_id: {
            type: 'string',
            title: 'Device ID',
            example: '11111111-1111-1111-1111-111111111111'
        },
        device_type: {
            type: 'string',
            title: 'Device Type',
            example: 'august_lock'
        },
        display_name: {
            type: 'string',
            title: 'Display Name',
            example: 'Front Door'
        },
        nickname: {
            type: 'string',
            title: 'Nickname',
            example: 'Front Door'
        },
        connected_account_id: {
            type: 'string',
            title: 'Connected Account ID',
            example: 'a0b4c8e2-6f1d-4b7a-9c3e-2d5f8a1b0c4e'
        },
        workspace_id: {
            type: 'string',
            title: 'Workspace ID',
            example: '398d80b7-3f96-47c2-b85a-6f8ba21d07be'
        },
        created_at: {
            type: 'string',
            format: 'date-time',
            title: 'Created At',
            example: '2026-11-30T08:55:10.000Z'
        },
        is_managed: {
            type: 'boolean',
            title: 'Is Managed',
            example: true
        },
        space_ids: {
            type: 'array',
            title: 'Space IDs',
            items: {
                type: 'string'
            },
            example: ['5afeb047-3277-4102-b8c4-99edf05b91d2']
        },
        can_remotely_lock: {
            type: 'boolean',
            title: 'Can Remotely Lock',
            example: true
        },
        can_remotely_unlock: {
            type: 'boolean',
            title: 'Can Remotely Unlock',
            example: true
        },
        can_program_online_access_codes: {
            type: 'boolean',
            title: 'Can Program Online Access Codes',
            example: true
        },
        properties: {
            type: 'object',
            title: 'Properties',
            required: ['online'],
            properties: {
                name: {
                    type: 'string',
                    title: 'Properties.Name',
                    example: 'Front Door'
                },
                online: {
                    type: 'boolean',
                    title: 'Properties.Online',
                    example: true
                },
                locked: {
                    type: 'boolean',
                    title: 'Properties.Locked',
                    example: true
                },
                door_open: {
                    type: 'boolean',
                    title: 'Properties.Door Open',
                    example: false
                },
                battery_level: {
                    type: 'number',
                    title: 'Properties.Battery Level',
                    example: 0.86
                },
                manufacturer: {
                    type: 'string',
                    title: 'Properties.Manufacturer',
                    example: 'august'
                },
                image_url: {
                    type: 'string',
                    title: 'Properties.Image URL',
                    example: 'https://connect.getseam.com/_next/image?url=august.png'
                },
                model: {
                    type: 'object',
                    title: 'Properties.Model',
                    properties: {
                        display_name: {
                            type: 'string',
                            title: 'Properties.Model.Display Name',
                            example: 'Lock'
                        },
                        manufacturer_display_name: {
                            type: 'string',
                            title: 'Properties.Model.Manufacturer Display Name',
                            example: 'August'
                        }
                    }
                }
            }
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

        const {
            search,
            manufacturer,
            deviceType,
            spaceId,
            connectedAccountId,
            outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Devices',
                value: 'result'
            });
        }

        // One request with a page of 500; Find does not page further.
        const body = await lib.request(context, '/devices/list', lib.compact({
            search: search,
            manufacturer: manufacturer,
            device_type: deviceType,
            space_id: spaceId,
            connected_account_id: connectedAccountId,
            limit: 500
        }));

        const records = body.devices || [];
        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
