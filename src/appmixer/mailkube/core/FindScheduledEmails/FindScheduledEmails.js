'use strict';

const lib = require('../../lib');

// The output contract of ONE scheduled email of GET /scheduled-emails, the same as Get Scheduled Email's.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'object', 'status', 'scheduled_at'],
    properties: {
        id: {
            type: 'string',
            title: 'Scheduled Email ID',
            example: '8f1d2c3b-4a5e-6f70-8910-a1b2c3d4e5f6'
        },
        message_id: {
            type: 'string',
            title: 'Message ID',
            example: '<8f1d2c3b-4a5e-6f70-8910-a1b2c3d4e5f6@msg.mailkube.com>'
        },
        object: {
            type: 'string',
            title: 'Object',
            example: 'scheduled_email'
        },
        status: {
            type: 'string',
            title: 'Status',
            example: 'scheduled'
        },
        scheduled_at: {
            type: 'string',
            format: 'date-time',
            title: 'Scheduled At',
            example: '2026-12-14T09:00:00Z'
        },
        created_at: {
            type: 'string',
            format: 'date-time',
            title: 'Created At',
            example: '2026-11-30T09:00:00Z'
        },
        batch_id: {
            type: ['string', 'null'],
            title: 'Batch ID',
            example: 'newsletter-2026-12'
        },
        subject: {
            type: 'string',
            title: 'Subject',
            example: 'Your December newsletter'
        },
        recipients: {
            type: 'string',
            title: 'Recipients',
            example: 'alice@example.com +2'
        },
        topic: {
            type: ['string', 'null'],
            title: 'Topic',
            example: 'newsletter'
        },
        tags: {
            type: 'array',
            title: 'Tags',
            items: {
                type: 'object',
                properties: {
                    name: {
                        type: 'string'
                    },
                    value: {
                        type: 'string'
                    }
                }
            },
            example: [
                {
                    name: 'campaign',
                    value: 'december'
                }
            ]
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { status, batchId, scheduledAtFrom, scheduledAtTo, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties,
                { label: 'Scheduled Emails', value: 'result' });
        }

        const query = lib.compact({
            status: status ? lib.normalizeMultiselectInput(status, context, 'Status').join(',') : undefined,
            batch_id: batchId,
            scheduled_at_gte: scheduledAtFrom ? lib.isoInstant(context, scheduledAtFrom, 'Scheduled From') : undefined,
            scheduled_at_lte: scheduledAtTo ? lib.isoInstant(context, scheduledAtTo, 'Scheduled To') : undefined
        });

        // One page: the API returns 10 per page, latest scheduled time first.
        const { data } = await lib.request(context, { path: '/scheduled-emails', params: query });
        const records = data.data || [];

        if (records.length === 0) {
            return context.sendJson(query, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records });
    }
};
