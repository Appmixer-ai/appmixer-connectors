'use strict';

const lib = require('../../lib');

const ITEM_SCHEMA = {
    type: 'object',
    required: ['name'],
    properties: {
        name: { type: 'string', title: 'Name', example: 'Rechnungseingang' },
        category: { type: 'string', title: 'Category', example: 'invoices_received' },
        debit_credit_identifier: { type: 'string', title: 'Debit/Credit Identifier', example: 'debit' }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { category, name, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Document Types', value: 'result' });
        }

        const { clientId } = lib.clientIdentity(context);
        const { data } = await lib.apiRequest(context, { api: 'documents', path: '/clients/' + clientId + '/document-types' });

        // The endpoint has no filters: filter here.
        const needle = name ? String(name).toLowerCase() : null;
        const types = (Array.isArray(data) ? data : [])
            .filter(type => !category || type.category === category)
            .filter(type => !needle || String(type.name || '').toLowerCase().includes(needle));

        if (types.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: types });
    }
};
