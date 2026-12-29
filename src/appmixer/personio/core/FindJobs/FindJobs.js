'use strict';

const lib = require('../../lib');

// One job of GET /v2/recruiting/jobs. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'name'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Job ID',
            example: '9823749'
        },
        name: {
            type: 'string',
            title: 'Name',
            example: 'Software Developer'
        },
        department: {
            type: 'object',
            title: 'Department',
            properties: {
                id: {
                    type: 'string',
                    title: 'Department.ID',
                    example: '324'
                },
                name: {
                    type: 'string',
                    title: 'Department.Name',
                    example: 'Engineering'
                }
            }
        },
        category: {
            type: 'object',
            title: 'Category',
            properties: {
                id: {
                    type: 'string',
                    title: 'Category.ID',
                    example: '12'
                },
                name: {
                    type: 'string',
                    title: 'Category.Name',
                    example: 'Technology'
                }
            }
        },
        company: {
            type: 'object',
            title: 'Company',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Company.ID',
                    example: '121315'
                }
            }
        },
        created_at: {
            type: 'object',
            title: 'Created At',
            properties: {
                'date-time': {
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
        updated_at: {
            type: 'object',
            title: 'Updated At',
            properties: {
                'date-time': {
                    type: 'string',
                    title: 'Updated At.Date Time',
                    example: '2026-02-10T09:00:00+01:00'
                },
                timezone: {
                    type: 'string',
                    title: 'Updated At.Timezone',
                    example: 'Europe/Berlin'
                }
            }
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { updatedSince, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Jobs',
                value: 'result'
            });
        }

        const params = lib.compact({
            limit: 200,
            'updated_at.gt': lib.toTimestamp(context, updatedSince, 'Updated Since')
        });
        const { items } = await lib.getPage(context, '/v2/recruiting/jobs', params);
        const records = items.map(lib.withoutMeta);

        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
