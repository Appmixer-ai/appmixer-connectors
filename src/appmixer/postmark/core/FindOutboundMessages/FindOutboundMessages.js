'use strict';

const lib = require('../../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: ['MessageID', 'MessageStream', 'From', 'Recipients', 'ReceivedAt', 'Status'],
    properties: {
        MessageID: {
            type: 'string',
            title: 'Message ID',
            example: '0ac29aee-e1cd-480d-b08d-4f48548ff48d'
        },
        MessageStream: {
            type: 'string',
            title: 'Message Stream',
            example: 'outbound'
        },
        From: {
            type: 'string',
            title: 'From',
            example: '"Joe" <joe@domain.com>'
        },
        To: {
            type: 'array',
            title: 'To',
            items: {
                type: 'object',
                properties: {
                    Email: {
                        type: 'string',
                        title: 'To.Email',
                        example: 'john.doe@yahoo.com'
                    },
                    Name: {
                        type: 'string',
                        title: 'To.Name',
                        example: 'John Doe'
                    }
                }
            },
            example: [
                {
                    Email: 'john.doe@yahoo.com',
                    Name: 'John Doe'
                }
            ]
        },
        Cc: {
            type: 'array',
            title: 'Cc',
            items: {
                type: 'object'
            },
            example: []
        },
        Bcc: {
            type: 'array',
            title: 'Bcc',
            items: {
                type: 'object'
            },
            example: []
        },
        Recipients: {
            type: 'array',
            title: 'Recipients',
            items: {
                type: 'string'
            },
            example: ['john.doe@yahoo.com']
        },
        Subject: {
            type: 'string',
            title: 'Subject',
            example: 'Parts Order #5454'
        },
        Tag: {
            type: 'string',
            title: 'Tag',
            example: 'Invitation'
        },
        Status: {
            type: 'string',
            title: 'Status',
            example: 'Sent'
        },
        ReceivedAt: {
            type: 'string',
            title: 'Received At',
            example: '2026-12-05T13:23:46.6123497-05:00',
            format: 'date-time'
        },
        TrackOpens: {
            type: 'boolean',
            title: 'Track Opens',
            example: true
        },
        TrackLinks: {
            type: 'string',
            title: 'Track Links',
            example: 'HtmlAndText'
        },
        Attachments: {
            type: 'array',
            title: 'Attachments',
            items: {
                type: 'string'
            },
            example: ['myfile.txt']
        },
        Metadata: {
            type: 'object',
            title: 'Metadata',
            example: {
                color: 'blue',
                'client-id': '12345'
            }
        },
        Sandboxed: {
            type: 'boolean',
            title: 'Sandboxed',
            example: false
        }
    }
};

// Max page size of GET /messages/outbound.
const PAGE_SIZE = 500;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            recipient, fromEmail, tag, status, subject, fromDate, toDate,
            messageStream, metadataKey, metadataValue, outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Messages', value: 'result' });
        }

        if (Boolean(metadataKey) !== Boolean(metadataValue)) {
            throw new context.CancelError('Fill in both Metadata Key and Metadata Value, or neither.');
        }

        const params = lib.compact({
            count: PAGE_SIZE,
            offset: 0,
            recipient,
            fromemail: fromEmail,
            tag,
            status,
            subject,
            fromdate: lib.toPostmarkDate(context, fromDate, 'From Date'),
            todate: lib.toPostmarkDate(context, toDate, 'To Date'),
            messagestream: messageStream
        });
        if (metadataKey) {
            params[`metadata_${metadataKey}`] = metadataValue;
        }

        const data = await lib.request(context, { path: '/messages/outbound', params });
        const records = data.Messages || [];

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
