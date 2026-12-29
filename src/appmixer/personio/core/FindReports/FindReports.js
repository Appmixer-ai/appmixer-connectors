'use strict';

const lib = require('../../lib');

// One report of GET /v2/reports. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'name'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Report ID',
            example: '550e8400-e29b-41d4-a716-446655440000'
        },
        name: {
            type: 'string',
            title: 'Name',
            example: 'Absence Rate 2026'
        },
        chart_type: {
            type: 'string',
            title: 'Chart Type',
            example: 'table'
        },
        person: {
            type: 'object',
            title: 'Owner',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Owner.ID',
                    example: '3003'
                }
            }
        },
        is_shared_with_anyone: {
            type: 'boolean',
            title: 'Shared',
            example: false
        },
        created_at: {
            type: 'object',
            title: 'Created At',
            properties: {
                date_time: {
                    type: 'string',
                    title: 'Created At.Date Time',
                    example: '2026-01-10T09:00:00+01:00'
                },
                timezone: {
                    type: 'string',
                    title: 'Created At.Timezone',
                    example: 'Europe/Berlin'
                }
            }
        },
        edited_at: {
            type: 'object',
            title: 'Edited At',
            properties: {
                date_time: {
                    type: 'string',
                    title: 'Edited At.Date Time',
                    example: '2026-02-10T09:00:00+01:00'
                },
                timezone: {
                    type: 'string',
                    title: 'Edited At.Timezone',
                    example: 'Europe/Berlin'
                }
            }
        },
        last_viewed_at: {
            type: 'object',
            title: 'Last Viewed At',
            properties: {
                date_time: {
                    type: 'string',
                    title: 'Last Viewed At.Date Time',
                    example: '2026-03-01T09:00:00+01:00'
                },
                timezone: {
                    type: 'string',
                    title: 'Last Viewed At.Timezone',
                    example: 'Europe/Berlin'
                }
            }
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { name, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Reports',
                value: 'result'
            });
        }

        const params = lib.compact({
            limit: 100,
            name: name && String(name).trim()
        });
        const { items } = await lib.getPage(context, '/v2/reports', params);
        const records = items.map(lib.withoutMeta);

        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
