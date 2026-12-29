'use strict';

const lib = require('../../lib');

// One employment of GET /v2/persons/{person_id}/employments. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Employment ID',
            example: 'c85d978e-1104-4762-be94-c868525eef45'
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
        status: {
            type: 'string',
            title: 'Status',
            example: 'ACTIVE'
        },
        type: {
            type: 'string',
            title: 'Type',
            example: 'INTERNAL'
        },
        position: {
            type: 'object',
            title: 'Position',
            properties: {
                title: {
                    type: 'string',
                    title: 'Position.Title',
                    example: 'Software Engineer'
                }
            }
        },
        employment_start_date: {
            type: 'string',
            title: 'Employment Start Date',
            example: '2026-04-01'
        },
        employment_end_date: {
            type: 'string',
            title: 'Employment End Date',
            example: '2027-03-31'
        },
        contract_end_date: {
            type: 'string',
            title: 'Contract End Date',
            example: '2027-03-31'
        },
        probation_end_date: {
            type: 'string',
            title: 'Probation End Date',
            example: '2026-09-30'
        },
        weekly_working_hours: {
            type: 'number',
            title: 'Weekly Working Hours',
            example: 40
        },
        full_time_weekly_working_hours: {
            type: 'number',
            title: 'Full Time Weekly Working Hours',
            example: 40
        },
        supervisor: {
            type: 'object',
            title: 'Supervisor',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Supervisor.ID',
                    example: '3010'
                }
            }
        },
        office: {
            type: 'object',
            title: 'Office',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Office.ID',
                    example: '12'
                }
            }
        },
        legal_entity: {
            type: 'object',
            title: 'Legal Entity',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Legal Entity.ID',
                    example: '1001'
                }
            }
        },
        job: {
            type: 'object',
            title: 'Job',
            required: [
                'id'
            ],
            properties: {
                id: {
                    type: 'string',
                    title: 'Job.ID',
                    example: '4e2d3b8a-56c1-4f0e-9f61-7d0a2b9c1e44'
                }
            }
        },
        org_units: {
            type: 'array',
            title: 'Org Units',
            items: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        title: 'ID',
                        example: '42'
                    },
                    type: {
                        type: 'string',
                        title: 'Type',
                        example: 'department'
                    }
                }
            },
            example: [
                {
                    id: '42',
                    type: 'department'
                }
            ]
        },
        cost_centers: {
            type: 'array',
            title: 'Cost Centers',
            items: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        title: 'ID',
                        example: '123'
                    },
                    weight: {
                        type: 'number',
                        title: 'Weight',
                        example: 100
                    }
                }
            },
            example: [
                {
                    id: '123',
                    weight: 100
                }
            ]
        },
        termination: {
            type: 'object',
            title: 'Termination',
            properties: {
                termination_date: {
                    type: 'string',
                    title: 'Termination.Termination Date',
                    example: '2027-03-31'
                },
                last_working_day: {
                    type: 'string',
                    title: 'Termination.Last Working Day',
                    example: '2027-03-31'
                },
                terminated_at: {
                    type: 'string',
                    title: 'Termination.Terminated At',
                    example: '2027-01-15'
                },
                type: {
                    type: 'string',
                    title: 'Termination.Type',
                    example: 'EMPLOYEE'
                },
                reason: {
                    type: 'string',
                    title: 'Termination.Reason',
                    example: 'Relocation'
                }
            }
        },
        created_at: {
            type: 'string',
            title: 'Created At',
            example: '2026-03-02T09:15:00Z'
        },
        updated_at: {
            type: 'string',
            title: 'Updated At',
            example: '2026-03-05T14:20:00Z'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { personId, updatedSince, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Employments',
                value: 'result'
            });
        }

        if (lib.isEmpty(personId)) {
            throw new context.CancelError('Person ID is required!');
        }
        const id = lib.requireId(context, personId, 'Person ID');
        const params = lib.compact({
            limit: 50,
            'updated_at.gt': lib.toTimestamp(context, updatedSince, 'Updated Since')
        });
        const { items } = await lib.getPage(context, '/v2/persons/' + id + '/employments', params);
        const records = items.map(lib.withoutMeta);

        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
