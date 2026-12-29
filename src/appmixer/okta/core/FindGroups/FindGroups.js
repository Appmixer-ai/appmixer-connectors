'use strict';

const lib = require('../../lib');

// The output contract of ONE group (dynamic out port).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'type', 'profile'],
    properties: {
        id: {
            type: 'string',
            title: 'Group ID',
            example: '00g1emaKYZTWRYYRRTSK'
        },
        type: {
            type: 'string',
            title: 'Type',
            example: 'OKTA_GROUP'
        },
        created: {
            type: 'string',
            format: 'date-time',
            title: 'Created',
            example: '2026-11-20T10:11:28.000Z'
        },
        lastUpdated: {
            type: 'string',
            format: 'date-time',
            title: 'Last Updated',
            example: '2026-11-21T19:16:43.000Z'
        },
        lastMembershipUpdated: {
            type: 'string',
            format: 'date-time',
            title: 'Last Membership Updated',
            example: '2026-11-22T19:15:32.000Z'
        },
        profile: {
            type: 'object',
            title: 'Profile',
            required: ['name'],
            properties: {
                name: {
                    type: 'string',
                    title: 'Profile.Name',
                    example: 'West Coast users'
                },
                description: {
                    type: 'string',
                    title: 'Profile.Description',
                    example: 'All users West of The Rockies'
                }
            }
        }
    }
};

// GET /api/v1/groups - one page of up to 200 groups.
// Okta Management API, operation listGroups (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
const buildQuery = (context, { query, type, search }) => {

    const modes = [query, type, search].filter(Boolean).length;
    if (modes > 1) {
        throw new context.CancelError('Use one filter: either Name Starts With, or Type, or Search Expression.');
    }
    const params = { limit: lib.PAGE_SIZE };
    if (query) {
        params.q = query;
    } else if (type) {
        params.filter = 'type eq ' + lib.filterValue(type);
    } else if (search) {
        params.search = search;
    }
    return params;
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Groups' });
        }

        const params = buildQuery(context, context.messages.in.content);
        const { items } = await lib.listPage(context, '/api/v1/groups', params);
        const groups = items.map(lib.mapGroup);

        if (groups.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, records: groups, outputType });
    }
};
