'use strict';

const lib = require('../../lib');

// One project of GET /v2/projects. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'name'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Project ID',
            example: '1234'
        },
        name: {
            type: 'string',
            title: 'Name',
            example: 'Website Relaunch'
        },
        status: {
            type: 'string',
            title: 'Status',
            example: 'ACTIVE'
        },
        project_code: {
            type: 'string',
            title: 'Project Code',
            example: 'PRJ-1234'
        },
        description: {
            type: 'string',
            title: 'Description',
            example: 'New company website'
        },
        assigned_to_all: {
            type: 'boolean',
            title: 'Assigned To All',
            example: false
        },
        billable: {
            type: 'boolean',
            title: 'Billable',
            example: true
        },
        client_name: {
            type: 'string',
            title: 'Client Name',
            example: 'ACME Inc.'
        },
        project_type: {
            type: 'string',
            title: 'Project Type',
            example: 'External'
        },
        cost_center: {
            type: 'object',
            title: 'Cost Center',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Cost Center.ID',
                    example: '123'
                }
            }
        },
        parent_project: {
            type: 'object',
            title: 'Parent Project',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Parent Project.ID',
                    example: '1200'
                }
            }
        },
        start: {
            type: 'object',
            title: 'Start',
            properties: {
                date: {
                    type: 'string',
                    title: 'Start.Date',
                    example: '2026-01-01'
                }
            }
        },
        end: {
            type: 'object',
            title: 'End',
            properties: {
                date: {
                    type: 'string',
                    title: 'End.Date',
                    example: '2026-12-31'
                }
            }
        },
        created_at: {
            type: 'string',
            title: 'Created At',
            example: '2026-01-01T09:00:00Z'
        },
        updated_at: {
            type: 'string',
            title: 'Updated At',
            example: '2026-02-01T09:00:00Z'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { name, status, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Projects',
                value: 'result'
            });
        }

        const params = lib.compact({
            limit: 200,
            name: name && String(name).trim(),
            status
        });
        const { items } = await lib.getPage(context, '/v2/projects', params);
        const records = items.map(lib.withoutMeta);

        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
