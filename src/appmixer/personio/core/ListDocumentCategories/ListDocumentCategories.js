'use strict';

const lib = require('../../lib');

// Document categories for the Document Category inspector fields. v2 has no categories endpoint;
// GET /v1/company/document-categories takes the same token.
module.exports = {

    async receive(context) {

        return lib.sendSourceItems(context, '/v1/company/document-categories', undefined, (data) => (data && Array.isArray(data.data) ? data.data : []).map(item => ({
            id: String(item.id),
            name: (item.attributes && item.attributes.name) || String(item.id)
        })));
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({ label: item.name, value: item.id }));
    }
};
