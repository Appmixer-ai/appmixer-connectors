'use strict';

const lib = require('../../lib');

// Active attendance projects (GET /v2/projects) for the Project inspector fields.
module.exports = {

    async receive(context) {

        return lib.sendSourceItems(context, '/v2/projects', { limit: 200, status: 'ACTIVE' }, (data) => lib.pageOf(data).items.map(item => lib.compact({
            id: String(item.id),
            name: item.name,
            status: item.status
        })));
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({ label: item.name, value: item.id }));
    }
};
