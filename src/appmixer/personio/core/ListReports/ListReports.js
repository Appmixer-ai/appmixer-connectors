'use strict';

const lib = require('../../lib');

// Custom reports available to the API (GET /v2/reports) for the Report inspector field.
module.exports = {

    async receive(context) {

        return lib.sendSourceItems(context, '/v2/reports', { limit: 100 }, (data) => lib.pageOf(data).items.map(item => lib.compact({
            id: String(item.id),
            name: item.name
        })));
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({ label: item.name, value: item.id }));
    }
};
