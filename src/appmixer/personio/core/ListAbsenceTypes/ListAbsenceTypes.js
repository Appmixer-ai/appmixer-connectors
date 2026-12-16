'use strict';

const lib = require('../../lib');

// Absence types (GET /v2/absence-types) for the Absence Type inspector fields.
module.exports = {

    async receive(context) {

        return lib.sendSourceItems(context, '/v2/absence-types', { limit: 100 }, (data) => lib.pageOf(data).items.map(item => lib.compact({
            id: String(item.id),
            name: item.name,
            category: item.category,
            unit: item.unit
        })));
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({ label: item.unit ? item.name + ' (' + (item.unit === 'HOUR' ? 'hours' : 'days') + ')' : item.name, value: item.id }));
    }
};
