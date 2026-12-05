'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'title',
        'etag'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Plan ID',
            example: 'xqQg5FS2LkCp935s-FIFm2QAFkHM'
        },
        title: {
            type: 'string',
            title: 'Title',
            example: 'Product Launch'
        },
        container: {
            type: 'object',
            title: 'Container',
            properties: {
                containerId: {
                    type: 'string',
                    title: 'Container.ID',
                    example: 'ebf3b108-5234-4e22-b93d-656d7dae5874'
                },
                type: {
                    type: 'string',
                    title: 'Container.Type',
                    example: 'group'
                },
                url: {
                    type: 'string',
                    title: 'Container.URL',
                    example: 'https://graph.microsoft.com/v1.0/groups/ebf3b108-5234-4e22-b93d-656d7dae5874'
                }
            }
        },
        owner: {
            type: 'string',
            title: 'Owner Group ID',
            example: 'ebf3b108-5234-4e22-b93d-656d7dae5874'
        },
        createdDateTime: {
            type: 'string',
            format: 'date-time',
            title: 'Created Date',
            example: '2026-12-05T10:30:00Z'
        },
        createdBy: {
            type: 'object',
            title: 'Created By',
            properties: {
                user: {
                    type: 'object',
                    title: 'Created By.User',
                    required: [
                        'id'
                    ],
                    properties: {
                        id: {
                            type: 'string',
                            title: 'Created By.User.ID',
                            example: 'b108ebf3-4e22-b93d-5234-dae5874656d7'
                        },
                        displayName: {
                            type: 'string',
                            title: 'Created By.User.Display Name',
                            example: 'Adele Vance'
                        }
                    }
                }
            }
        },
        etag: {
            type: 'string',
            title: 'ETag',
            example: 'W/"JzEtVGFzayAgQEBAQEBAQEBAQEBAQEBAWCc="'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { groupId, title, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Plans', value: 'result' });
        }

        const path = groupId
            ? `/groups/${encodeURIComponent(groupId)}/planner/plans`
            : '/me/planner/plans';
        let plans = (await lib.listPage(context, path)).map(lib.mapEntity);

        if (title) {
            const needle = title.toLowerCase();
            plans = plans.filter(plan => (plan.title || '').toLowerCase().includes(needle));
        }

        if (plans.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: plans.slice(0, lib.MAX_FIND_RESULTS) });
    }
};
