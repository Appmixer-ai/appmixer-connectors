'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'userId',
        'workspaceId',
        'timeInterval'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Time Entry ID',
            example: '64c777ddd3fcab07cfbb210c'
        },
        description: {
            type: 'string',
            title: 'Description',
            example: 'Fixing the login bug'
        },
        userId: {
            type: 'string',
            title: 'User ID',
            example: '5a0ab5acb07987125438b60f'
        },
        workspaceId: {
            type: 'string',
            title: 'Workspace ID',
            example: '64a687e29ae1f428e7ebe303'
        },
        projectId: {
            type: 'string',
            title: 'Project ID',
            example: '25b687e29ae1f428e7ebe123'
        },
        taskId: {
            type: 'string',
            title: 'Task ID',
            example: '54m377ddd3fcab07cfbb432w'
        },
        tagIds: {
            type: 'array',
            title: 'Tag IDs',
            items: {
                type: 'string'
            },
            example: [
                '321r77ddd3fcab07cfbb567y'
            ]
        },
        billable: {
            type: 'boolean',
            title: 'Billable',
            example: true
        },
        type: {
            type: 'string',
            title: 'Type',
            example: 'REGULAR'
        },
        isLocked: {
            type: 'boolean',
            title: 'Locked',
            example: false
        },
        timeInterval: {
            type: 'object',
            title: 'Time Interval',
            required: [
                'start'
            ],
            properties: {
                start: {
                    type: 'string',
                    title: 'Time Interval.Start',
                    example: '2026-12-01T09:00:00Z',
                    format: 'date-time'
                },
                end: {
                    type: 'string',
                    title: 'Time Interval.End',
                    example: '2026-12-01T10:30:00Z',
                    format: 'date-time'
                },
                duration: {
                    type: 'string',
                    title: 'Time Interval.Duration',
                    example: 'PT1H30M'
                }
            }
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const content = context.messages.in.content;
        const { userId, description, start, end, projectId, taskId, tagIds, inProgress, outputType } = content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Time Entries', value: 'result' });
        }

        const workspaceId = await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId);
        const user = await lib.resolveUserId(context, userId);

        // One page; Find components do not paginate. Clockify returns the newest entries first.
        const params = {
            'page-size': lib.PAGE_SIZE,
            description,
            start: lib.toClockifyDate(context, start, 'Start After'),
            end: lib.toClockifyDate(context, end, 'End Before'),
            project: projectId,
            task: taskId,
            tags: tagIds ? lib.normalizeMultiselectInput(tagIds, context, 'Tags') : undefined
        };
        if (inProgress) {
            params['in-progress'] = true;
        }

        const { data } = await lib.apiRequest(context, {
            path: lib.workspacePath(workspaceId, 'user', user, 'time-entries'),
            params
        });
        const records = Array.isArray(data) ? data : [];

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
