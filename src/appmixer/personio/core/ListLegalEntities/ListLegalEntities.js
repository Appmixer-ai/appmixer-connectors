'use strict';

const lib = require('../../lib');

// Legal entities (GET /v2/legal-entities) for the Legal Entity inspector field.
module.exports = {

    async receive(context) {

        return lib.sendSourceItems(context, '/v2/legal-entities', { limit: 100 }, (data) => lib.pageOf(data).items.map(item => lib.compact({
            id: String(item.id),
            name: item.name,
            status: item.status,
            country: item.country
        })));
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({ label: item.name, value: item.id }));
    }
};
