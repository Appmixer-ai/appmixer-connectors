'use strict';

const lib = require('../../lib');

// The output contract of ONE item. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['access_method_id', 'workspace_id', 'display_name', 'mode', 'created_at', 'is_issued', 'display_status', 'errors', 'warnings'],
    properties: {
        access_method_id: {
            type: 'string',
            title: 'Access Method ID',
            example: 'a4f7c8b1-23d9-4c4e-9e57-6b1f0c2d8e31'
        },
        mode: {
            type: 'string',
            title: 'Mode',
            example: 'code'
        },
        display_name: {
            type: 'string',
            title: 'Display Name',
            example: 'PIN Code'
        },
        code: {
            type: 'string',
            title: 'Code',
            example: '4829'
        },
        instant_key_url: {
            type: 'string',
            title: 'Instant Key URL',
            example: 'https://ik.seam.co/ABCXYZ'
        },
        is_issued: {
            type: 'boolean',
            title: 'Is Issued',
            example: true
        },
        issued_at: {
            type: 'string',
            format: 'date-time',
            title: 'Issued At',
            example: '2026-11-30T09:12:51.000Z'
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
            example: 'Issued'
        },
        is_encoding_required: {
            type: 'boolean',
            title: 'Is Encoding Required',
            example: false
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
            accessGrantId,
            accessGrantKey,
            deviceId,
            entranceId,
            spaceId,
            outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Access Methods',
                value: 'result'
            });
        }

        // One request with a page of 500; Find does not page further.
        const body = await lib.request(context, '/access_methods/list', lib.compact({
            access_grant_id: accessGrantId,
            access_grant_key: accessGrantKey,
            device_id: deviceId,
            acs_entrance_id: entranceId,
            space_id: spaceId,
            limit: 500
        }));

        const records = body.access_methods || [];
        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
