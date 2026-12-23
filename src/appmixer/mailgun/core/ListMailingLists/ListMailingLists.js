'use strict';

const lib = require('../../lib');

// Mailing lists (GET /v3/lists/pages, one page of 100) for the Mailing List inspector fields.
module.exports = {

    async receive(context) {

        return lib.sendSourceItems(context, '/v3/lists/pages', { limit: 100 }, (data) => {
            return (Array.isArray(data.items) ? data.items : []).map(item => lib.compact({
                address: item.address,
                name: item.name
            }));
        });
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({
            label: item.name ? item.name + ' <' + item.address + '>' : item.address,
            value: item.address
        }));
    }
};
