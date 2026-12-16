'use strict';

const lib = require('../../lib');

// Cost centers (GET /v2/cost-centers) for the Cost Center inspector field.
module.exports = {

    async receive(context) {

        return lib.sendSourceItems(context, '/v2/cost-centers', { limit: 100 }, (data) => lib.pageOf(data).items.map(item => lib.compact({
            id: String(item.id),
            name: item.name
        })));
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({ label: item.name, value: item.id }));
    }
};
