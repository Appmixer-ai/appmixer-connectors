'use strict';

const lib = require('../../lib');

// Domains (GET /v4/domains, one page of up to 1000) for the Domain inspector fields.
module.exports = {

    async receive(context) {

        return lib.sendSourceItems(context, '/v4/domains', { sort: 'name', limit: 1000 }, (data) => {
            return (Array.isArray(data.items) ? data.items : []).map(item => lib.compact({
                name: item.name,
                state: item.state
            }));
        });
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({
            label: item.state && item.state !== 'active' ? item.name + ' (' + item.state + ')' : item.name,
            value: item.name
        }));
    }
};
