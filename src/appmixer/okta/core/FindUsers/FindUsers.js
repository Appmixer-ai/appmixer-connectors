'use strict';

const lib = require('../../lib');

// The output contract of ONE user. The out port is dynamic (outputType), so this is where its
// schema lives.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'status', 'created', 'profile'],
    properties: {
        id: {
            type: 'string',
            title: 'User ID',
            example: '00ub0oNGTSWTBKOLGLNR'
        },
        status: {
            type: 'string',
            title: 'Status',
            example: 'ACTIVE'
        },
        created: {
            type: 'string',
            format: 'date-time',
            title: 'Created',
            example: '2026-11-20T16:39:18.000Z'
        },
        activated: {
            type: 'string',
            format: 'date-time',
            title: 'Activated',
            example: '2026-11-20T16:39:19.000Z'
        },
        statusChanged: {
            type: 'string',
            format: 'date-time',
            title: 'Status Changed',
            example: '2026-11-20T16:39:19.000Z'
        },
        lastLogin: {
            type: 'string',
            format: 'date-time',
            title: 'Last Login',
            example: '2026-11-21T08:12:40.000Z'
        },
        lastUpdated: {
            type: 'string',
            format: 'date-time',
            title: 'Last Updated',
            example: '2026-11-21T09:36:25.344Z'
        },
        passwordChanged: {
            type: 'string',
            format: 'date-time',
            title: 'Password Changed',
            example: '2026-11-20T16:39:19.000Z'
        },
        profile: {
            type: 'object',
            title: 'Profile',
            required: ['login'],
            properties: {
                login: {
                    type: 'string',
                    title: 'Profile.Login',
                    example: 'isaac.brock@example.com'
                },
                email: {
                    type: 'string',
                    title: 'Profile.Email',
                    example: 'isaac.brock@example.com'
                },
                firstName: {
                    type: 'string',
                    title: 'Profile.First Name',
                    example: 'Isaac'
                },
                lastName: {
                    type: 'string',
                    title: 'Profile.Last Name',
                    example: 'Brock'
                },
                displayName: {
                    type: 'string',
                    title: 'Profile.Display Name',
                    example: 'Isaac Brock'
                },
                secondEmail: {
                    type: 'string',
                    title: 'Profile.Secondary Email',
                    example: 'isaac@example.org'
                },
                mobilePhone: {
                    type: 'string',
                    title: 'Profile.Mobile Phone',
                    example: '+1-555-415-1337'
                },
                title: {
                    type: 'string',
                    title: 'Profile.Title',
                    example: 'Director'
                },
                department: {
                    type: 'string',
                    title: 'Profile.Department',
                    example: 'Engineering'
                },
                organization: {
                    type: 'string',
                    title: 'Profile.Organization',
                    example: 'Okta'
                },
                employeeNumber: {
                    type: 'string',
                    title: 'Profile.Employee Number',
                    example: '187'
                }
            }
        }
    }
};

// GET /api/v1/users - one page of up to 200 users.
// Okta Management API, operation listUsers (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
// Okta offers three ways to narrow the list: q (simple start-of-name lookup), filter (exact values
// of a few properties, read from the primary store) and search (expressions, eventually
// consistent). The component uses one of them per request.
const buildQuery = (context, { query, login, email, status, search }) => {

    const filters = [];
    if (login) {
        filters.push('profile.login eq ' + lib.filterValue(login));
    }
    if (email) {
        filters.push('profile.email eq ' + lib.filterValue(email));
    }
    if (status) {
        filters.push('status eq ' + lib.filterValue(status));
    }
    const modes = [query ? 1 : 0, filters.length ? 1 : 0, search ? 1 : 0].reduce((a, b) => a + b, 0);
    if (modes > 1) {
        throw new context.CancelError(
            'Use one kind of filter: either Name or Email Starts With, or Login / Email / Status, or Search Expression.'
        );
    }

    const params = { limit: lib.PAGE_SIZE };
    if (query) {
        params.q = query;
    } else if (filters.length) {
        params.filter = filters.join(' and ');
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
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Users' });
        }

        const params = buildQuery(context, context.messages.in.content);
        const { items } = await lib.listPage(context, '/api/v1/users', params);
        const users = items.map(lib.mapUser);

        if (users.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, records: users, outputType });
    }
};
