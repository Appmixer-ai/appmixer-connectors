'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id',
        'title',
        'planId',
        'bucketId',
        'percentComplete',
        'priority',
        'createdDateTime',
        'hasDescription',
        'previewType',
        'orderHint',
        'checklistItemCount',
        'activeChecklistItemCount',
        'referenceCount',
        'assignments',
        'appliedCategories',
        'assigneeIds',
        'etag'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Task ID',
            example: '01gzSlKkIUSUl6DF_EilrmQAKDhh'
        },
        title: {
            type: 'string',
            title: 'Title',
            example: 'Update client list'
        },
        planId: {
            type: 'string',
            title: 'Plan ID',
            example: 'xqQg5FS2LkCp935s-FIFm2QAFkHM'
        },
        bucketId: {
            type: 'string',
            title: 'Bucket ID',
            example: 'hsOf2dhOJkqyYYZEtdzDe2QAIUCR'
        },
        percentComplete: {
            type: 'integer',
            title: 'Percent Complete',
            example: 50
        },
        priority: {
            type: 'integer',
            title: 'Priority',
            example: 5
        },
        startDateTime: {
            type: 'string',
            format: 'date-time',
            title: 'Start Date',
            example: '2026-12-07T08:00:00Z'
        },
        dueDateTime: {
            type: 'string',
            format: 'date-time',
            title: 'Due Date',
            example: '2026-12-14T17:00:00Z'
        },
        completedDateTime: {
            type: 'string',
            format: 'date-time',
            title: 'Completed Date',
            example: '2026-12-12T15:20:00Z'
        },
        createdDateTime: {
            type: 'string',
            format: 'date-time',
            title: 'Created Date',
            example: '2026-12-05T10:30:00Z'
        },
        hasDescription: {
            type: 'boolean',
            title: 'Has Description',
            example: true
        },
        previewType: {
            type: 'string',
            title: 'Preview Type',
            example: 'automatic'
        },
        orderHint: {
            type: 'string',
            title: 'Order Hint',
            example: '8585269241124340000'
        },
        assigneePriority: {
            type: 'string',
            title: 'Assignee Priority',
            example: '8585269241124340000'
        },
        conversationThreadId: {
            type: 'string',
            title: 'Conversation Thread ID',
            example: 'AAQkAGNmMjRmNDYzLWUyNDUtNGU2Ny1iZDE5LWE4ZDI2YjVhNjAwNAAQAGM1m8nJ9ZtBhD_dM6Lhs7I='
        },
        checklistItemCount: {
            type: 'integer',
            title: 'Checklist Item Count',
            example: 2
        },
        activeChecklistItemCount: {
            type: 'integer',
            title: 'Active Checklist Item Count',
            example: 1
        },
        referenceCount: {
            type: 'integer',
            title: 'Reference Count',
            example: 1
        },
        assigneeIds: {
            type: 'array',
            title: 'Assignee IDs',
            items: {
                type: 'string'
            },
            example: [
                'fbab97d0-4932-4511-b675-204639209557'
            ]
        },
        assignments: {
            type: 'object',
            title: 'Assignments',
            properties: {},
            example: {
                'fbab97d0-4932-4511-b675-204639209557': {
                    '@odata.type': '#microsoft.graph.plannerAssignment',
                    assignedBy: {
                        user: {
                            id: '6463a5ce-2119-4198-9f2a-628761df4a62'
                        }
                    },
                    assignedDateTime: '2026-12-05T10:30:00Z',
                    orderHint: 'RWk1'
                }
            }
        },
        appliedCategories: {
            type: 'object',
            title: 'Applied Categories',
            properties: {},
            example: {
                category1: true
            }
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
                            example: '6463a5ce-2119-4198-9f2a-628761df4a62'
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
        completedBy: {
            type: 'object',
            title: 'Completed By',
            properties: {
                user: {
                    type: 'object',
                    title: 'Completed By.User',
                    required: [
                        'id'
                    ],
                    properties: {
                        id: {
                            type: 'string',
                            title: 'Completed By.User.ID',
                            example: 'fbab97d0-4932-4511-b675-204639209557'
                        },
                        displayName: {
                            type: 'string',
                            title: 'Completed By.User.Display Name',
                            example: 'Megan Bowen'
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

        const { planId, bucketId, title, status, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Tasks', value: 'result' });
        }

        let path = '/me/planner/tasks';
        if (bucketId) {
            path = `/planner/buckets/${encodeURIComponent(bucketId)}/tasks`;
        } else if (planId) {
            path = `/planner/plans/${encodeURIComponent(planId)}/tasks`;
        }

        let tasks = (await lib.listPage(context, path)).map(lib.mapTask);

        if (title) {
            const needle = title.toLowerCase();
            tasks = tasks.filter(task => (task.title || '').toLowerCase().includes(needle));
        }
        if (status === 'completed') {
            tasks = tasks.filter(task => task.percentComplete === 100);
        } else if (status === 'open') {
            tasks = tasks.filter(task => task.percentComplete !== 100);
        }

        if (tasks.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: tasks.slice(0, lib.MAX_FIND_RESULTS) });
    }
};
