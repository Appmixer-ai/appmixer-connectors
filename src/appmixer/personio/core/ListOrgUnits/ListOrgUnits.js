'use strict';

const lib = require('../../lib');

// Departments or teams (GET /v2/org-units) for the Department and Team inspector fields. The
// inspector source passes orgUnitType in the properties.
module.exports = {

    async receive(context) {

        const { orgUnitType } = context.properties || {};
        const type = orgUnitType === 'team' ? 'team' : 'department';

        return lib.sendSourceItems(context, '/v2/org-units', { type, limit: 100, sort: 'name' }, (data) => lib.pageOf(data).items.map(item => lib.compact({
            id: String(item.id),
            type: item.type,
            name: item.name
        })));
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({ label: item.name, value: item.id }));
    }
};
