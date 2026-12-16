'use strict';

const lib = require('../../lib');

// One person of GET /v2/persons. Exported because the out port is dynamic.
const ITEM_SCHEMA = {
    type: 'object',
    required: [
        'id'
    ],
    properties: {
        id: {
            type: 'string',
            title: 'Person ID',
            example: '3003'
        },
        email: {
            type: 'string',
            title: 'Email',
            example: 'jen.doe@example.com'
        },
        first_name: {
            type: 'string',
            title: 'First Name',
            example: 'Jen'
        },
        last_name: {
            type: 'string',
            title: 'Last Name',
            example: 'Doe'
        },
        preferred_name: {
            type: 'string',
            title: 'Preferred Name',
            example: 'Jenny'
        },
        gender: {
            type: 'string',
            title: 'Gender',
            example: 'FEMALE'
        },
        status: {
            type: 'string',
            title: 'Status',
            example: 'ACTIVE'
        },
        profile_picture: {
            type: 'object',
            title: 'Profile Picture',
            properties: {
                url: {
                    type: 'string',
                    title: 'Profile Picture.URL',
                    example: 'https://api.personio.de/v1/company/employees/3003/profile-picture'
                }
            }
        },
        custom_attributes: {
            type: 'array',
            title: 'Custom Attributes',
            items: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        title: 'ID',
                        example: 'dynamic_305'
                    },
                    type: {
                        type: 'string',
                        title: 'Type',
                        example: 'STRING'
                    },
                    global_id: {
                        type: 'string',
                        title: 'Global ID',
                        example: 'color'
                    },
                    label: {
                        type: 'string',
                        title: 'Label',
                        example: 'Favourite color'
                    },
                    value: {
                        title: 'Value',
                        example: 'Red'
                    }
                }
            },
            example: [
                {
                    id: 'dynamic_305',
                    type: 'STRING',
                    global_id: 'color',
                    label: 'Favourite color',
                    value: 'Red'
                }
            ]
        },
        employments: {
            type: 'array',
            title: 'Employments',
            items: {
                type: 'object',
                properties: {
                    id: {
                        type: 'string',
                        title: 'ID',
                        example: 'c85d978e-1104-4762-be94-c868525eef45'
                    }
                }
            },
            example: [
                {
                    id: 'c85d978e-1104-4762-be94-c868525eef45'
                }
            ]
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

        const { email, firstName, lastName, status, personIds, updatedSince, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Persons',
                value: 'result'
            });
        }

        // One page of up to 50 persons (the API maximum): the component description tells users to narrow
        // the filters instead of paging through the whole company.
        const params = lib.compact({
            limit: 50,
            email: email && String(email).trim(),
            first_name: firstName && String(firstName).trim(),
            last_name: lastName && String(lastName).trim(),
            status,
            id: lib.idList(personIds),
            'updated_at.gt': lib.toTimestamp(context, updatedSince, 'Updated Since')
        });
        const { items } = await lib.getPage(context, '/v2/persons', params);
        const records = items.map(lib.withoutMeta);

        if (!records.length) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
