'use strict';

const lib = require('../../lib');

// One absence period of GET /v2/absence-periods. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'person',
        'starts_from',
        'absence_type'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Absence Period ID',
            example: 'bbc6fa09-d8fe-4de0-be03-f0a1d48df766'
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
        absence_type: {
            type: 'object',
            title: 'Absence Type',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Absence Type.ID',
                    example: 'abc6fa09-d8fe-4de0-be03-f0a1d48df7bb'
                }
            }
        },
        starts_from: {
            type: 'object',
            title: 'Starts From',
            required: [
                'date_time'
            ],
            properties: {
                date_time: {
                    type: 'string',
                    title: 'Starts From.Date Time',
                    example: '2026-07-06T00:00:00'
                },
                type: {
                    type: 'string',
                    title: 'Starts From.Type',
                    example: 'FIRST_HALF'
                }
            }
        },
        ends_at: {
            type: 'object',
            title: 'Ends At',
            properties: {
                date_time: {
                    type: 'string',
                    title: 'Ends At.Date Time',
                    example: '2026-07-10T00:00:00'
                },
                type: {
                    type: 'string',
                    title: 'Ends At.Type',
                    example: 'SECOND_HALF'
                }
            }
        },
        timezone_id: {
            type: 'string',
            title: 'Timezone ID',
            example: 'Europe/Berlin'
        },
        comment: {
            type: 'string',
            title: 'Comment',
            example: 'Summer holiday'
        },
        approval: {
            type: 'object',
            title: 'Approval',
            properties: {
                status: {
                    type: 'string',
                    title: 'Approval.Status',
                    example: 'APPROVED'
                }
            }
        },
        created_at: {
            type: 'string',
            title: 'Created At',
            example: '2026-06-01T08:00:00Z'
        },
        updated_at: {
            type: 'string',
            title: 'Updated At',
            example: '2026-06-02T10:30:00Z'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            personId,
            absenceTypeId,
            startsFrom,
            startsUntil,
            updatedSince,
            outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Absence Periods',
                value: 'result'
            });
        }

        // Period dates are stored as local date-times without offset (2026-07-06T00:00:00), but the
        // filter only accepts an RFC 3339 date-time (400 without the offset). Personio compares the
        // wall-clock part, so 2026-07-06T00:00:00Z matches a period that starts that local midnight.
        const from = lib.toDate(context, startsFrom, 'Starts On or After');
        const until = lib.toDate(context, startsUntil, 'Starts On or Before');
        const params = lib.compact({
            limit: 100,
            'person.id': lib.idList(personId),
            'absence_type.id': lib.idList(absenceTypeId),
            'starts_from.date_time.gte': from && lib.localDateTime(from) + 'Z',
            'starts_from.date_time.lte': until && lib.localDateTime(until, '23:59:59') + 'Z',
            'updated_at.gte': lib.toTimestamp(context, updatedSince, 'Updated Since')
        });
        const { items } = await lib.getPage(context, '/v2/absence-periods', params);
        const records = items.map(lib.withoutMeta);

        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
