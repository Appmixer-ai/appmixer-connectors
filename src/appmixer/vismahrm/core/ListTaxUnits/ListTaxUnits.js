'use strict';

const lib = require('../../lib');

// GET /taxUnits: names and numbers are timelines, the value active today is shown.
module.exports = {

    async receive(context) {

        return lib.sendSourceItems(context, 'taxUnits', async () => {
            const { data } = await lib.request(context, { path: '/taxUnits', params: { 'page-size': lib.MAX_PAGE_SIZE } });
            const day = lib.today();
            return (Array.isArray(data) ? data : []).map(unit => lib.compact({
                id: unit.id,
                name: lib.activeValue(unit.names, day) || unit.id,
                taxUnitNr: lib.activeValue(unit.taxUnitNrs, day)
            }));
        });
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({
            label: item.taxUnitNr ? item.name + ' (' + item.taxUnitNr + ')' : item.name,
            value: item.id
        }));
    }
};
