'use strict';

const lib = require('../../lib');

const LIMIT = 100;

// The output contract of ONE search result. Exported because the out port is dynamic.
// Must be declared above module.exports.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['title', 'entityType'],
    properties: {
        id: { type: 'string', title: 'Content ID', example: '557060' },
        type: { type: 'string', title: 'Content Type', example: 'page' },
        entityType: { type: 'string', title: 'Entity Type', example: 'content' },
        title: { type: 'string', title: 'Title', example: 'Q3 Planning' },
        excerpt: { type: 'string', title: 'Excerpt', example: 'Agenda for the Q3 planning meeting...' },
        url: {
            type: 'string',
            title: 'URL',
            example: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/557060/Q3+Planning'
        },
        spaceName: { type: 'string', title: 'Space Name', example: 'Engineering' },
        lastModified: {
            type: 'string',
            title: 'Last Modified',
            example: '2026-11-27T10:15:30.000Z',
            format: 'date-time'
        }
    }
};

function mapResult(result, base) {

    const content = result.content || {};
    const container = result.resultGlobalContainer || {};
    return {
        id: content.id,
        type: content.type,
        entityType: result.entityType,
        title: result.title,
        excerpt: result.excerpt,
        url: base && result.url ? base + result.url : result.url,
        spaceName: container.title,
        lastModified: result.lastModified
    };
}

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { cql, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Results', value: 'result' });
        }

        if (!cql) {
            throw new context.CancelError('CQL Query is required!');
        }

        // CQL search is only in the v1 API.
        // https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-search/#api-wiki-rest-api-search-get
        const { data } = await lib.request(context, {
            method: 'GET',
            url: lib.v1Url(context, '/search'),
            params: { cql, limit: LIMIT }
        });

        const base = lib.links(data).base;
        const items = (data.results || []).map(result => mapResult(result, base));

        if (items.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: items });
    }
};
