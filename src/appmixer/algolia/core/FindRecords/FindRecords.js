'use strict';

const lib = require('../../lib');

// The output contract of ONE item: the record's objectID and the record itself (its attributes
// depend on the index). Get Record returns the same shape.
const ITEM_SCHEMA = {
    type: 'object',
    required: ['objectID', 'record'],
    properties: {
        objectID: { type: 'string', title: 'Object ID', example: 'product-1042' },
        record: {
            type: 'object',
            title: 'Record',
            properties: {},
            example: { objectID: 'product-1042', name: 'Blue T-shirt', price: 19.9, category: 'apparel' }
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { indexName, query, filters, attributesToRetrieve, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Records', value: 'result' });
        }

        if (!indexName) {
            throw new context.CancelError('Index Name is required!');
        }

        const body = {
            query: query || '',
            hitsPerPage: lib.MAX_HITS_PER_PAGE,
            page: 0,
            attributesToHighlight: [],
            attributesToSnippet: []
        };
        if (filters) {
            body.filters = filters;
        }
        const attributes = lib.toAttributeList(attributesToRetrieve);
        if (attributes) {
            body.attributesToRetrieve = attributes;
        }

        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: lib.indexPath(indexName, '/query'),
            data: body
        });

        const records = (data.hits || []).map(hit => lib.toRecordItem(hit));
        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
