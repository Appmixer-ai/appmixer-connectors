'use strict';

const lib = require('../../lib');

// One attendance period of GET /v2/attendance-periods. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'person',
        'type',
        'approval'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Attendance Period ID',
            example: '123e4567-e89b-12d3-a456-426614174000'
        },
        person: {
            type: 'object',
            title: 'Person',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Person.ID',
                    example: '3003'
                }
            }
        },
        type: {
            type: 'string',
            title: 'Type',
            example: 'WORK'
        },
        approval: {
            type: 'object',
            title: 'Approval',
            properties: {
                status: {
                    type: 'string',
                    title: 'Approval.Status',
                    example: 'CONFIRMED'
                }
            }
        },
        start: {
            type: 'object',
            title: 'Start',
            properties: {
                date_time: {
                    type: 'string',
                    title: 'Start.Date Time',
                    example: '2026-03-02T09:00:00'
                }
            }
        },
        end: {
            type: 'object',
            title: 'End',
            properties: {
                date_time: {
                    type: 'string',
                    title: 'End.Date Time',
                    example: '2026-03-02T17:30:00'
                }
            }
        },
        duration: {
            type: 'string',
            title: 'Duration',
            example: 'PT8H30M'
        },
        attribution_date: {
            type: 'string',
            title: 'Attribution Date',
            example: '2026-03-02'
        },
        comment: {
            type: 'string',
            title: 'Comment',
            example: 'Client workshop'
        },
        project: {
            type: 'object',
            title: 'Project',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Project.ID',
                    example: '1234'
                }
            }
        },
        is_auto_generated: {
            type: 'boolean',
            title: 'Auto Generated',
            example: false
        },
        legacy_break: {
            type: 'integer',
            title: 'Legacy Break',
            example: 30
        },
        created_at: {
            type: 'string',
            title: 'Created At',
            example: '2026-03-02T17:35:00Z'
        },
        updated_at: {
            type: 'string',
            title: 'Updated At',
            example: '2026-03-02T17:35:00Z'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { personId, projectId, status, dateFrom, dateTo, updatedSince, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Attendance Periods',
                value: 'result'
            });
        }

        const params = lib.compact({
            limit: 100,
            sort: '-start.date_time',
            'person.id': lib.idList(personId),
            'project.id': lib.idList(projectId),
            status,
            'attribution_date.gte': lib.toDate(context, dateFrom, 'Date From'),
            'attribution_date.lte': lib.toDate(context, dateTo, 'Date To'),
            'updated_at.gte': lib.toTimestamp(context, updatedSince, 'Updated Since')
        });
        const { items } = await lib.getPage(context, '/v2/attendance-periods', params);
        const records = items.map(lib.withoutMeta);

        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
