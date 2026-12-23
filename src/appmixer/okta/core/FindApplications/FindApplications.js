'use strict';

const lib = require('../../lib');

// The output contract of ONE application (dynamic out port).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'name', 'label', 'status'],
    properties: {
        id: {
            type: 'string',
            title: 'Application ID',
            example: '0oafxqCAJWWGELFTYASJ'
        },
        name: {
            type: 'string',
            title: 'Name',
            example: 'bookmark'
        },
        label: {
            type: 'string',
            title: 'Label',
            example: 'Sample Bookmark App'
        },
        status: {
            type: 'string',
            title: 'Status',
            example: 'ACTIVE'
        },
        signOnMode: {
            type: 'string',
            title: 'Sign-On Mode',
            example: 'BOOKMARK'
        },
        created: {
            type: 'string',
            format: 'date-time',
            title: 'Created',
            example: '2026-11-21T14:11:24.000Z'
        },
        lastUpdated: {
            type: 'string',
            format: 'date-time',
            title: 'Last Updated',
            example: '2026-11-21T14:11:24.000Z'
        }
    }
};

// GET /api/v1/apps - one page of up to 200 applications.
// Okta Management API, operation listApplications (https://developer.okta.com/docs/api/openapi/okta-management/guides/overview)
const buildQuery = (context, { query, status }) => {

    if (query && status) {
        throw new context.CancelError('Use one filter: either Name or Label Starts With, or Status.');
    }
    const params = { limit: lib.PAGE_SIZE };
    if (query) {
        params.q = query;
    } else if (status) {
        params.filter = 'status eq ' + lib.filterValue(status);
    }
    return params;
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Applications' });
        }

        const params = buildQuery(context, context.messages.in.content);
        const { items } = await lib.listPage(context, '/api/v1/apps', params);
        const apps = items.map(lib.mapApplication);

        if (apps.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, records: apps, outputType });
    }
};
