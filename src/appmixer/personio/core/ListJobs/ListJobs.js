'use strict';

const lib = require('../../lib');

// Recruiting jobs (GET /v2/recruiting/jobs) for the Job inspector field.
module.exports = {

    async receive(context) {

        return lib.sendSourceItems(context, '/v2/recruiting/jobs', { limit: 200 }, (data) => lib.pageOf(data).items.map(item => lib.compact({
            id: String(item.id),
            name: item.name
        })));
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({ label: item.name, value: item.id }));
    }
};
