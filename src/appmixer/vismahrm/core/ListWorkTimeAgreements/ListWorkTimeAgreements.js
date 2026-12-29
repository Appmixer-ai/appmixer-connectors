'use strict';

const lib = require('../../lib');

// GET /workTimeAgreements: the default agreements of Visma (Normalarbeidstid 37,5 t/u, ...) and the
// company's own. Agreements that ended before today are left out.
module.exports = {

    async receive(context) {

        return lib.sendSourceItems(context, 'workTimeAgreements', async () => {
            const { data } = await lib.request(context, {
                path: '/workTimeAgreements',
                params: { 'page-size': lib.MAX_PAGE_SIZE }
            });
            const body = lib.parseBody(data);
            const items = Array.isArray(body) ? body : (body && Array.isArray(body.data) ? body.data : []);
            const day = lib.today();
            return items
                .filter(item => item && item.id && (!item.activeEnd || String(item.activeEnd).slice(0, 10) >= day))
                .map(item => ({ id: item.id, name: item.name || item.id }));
        });
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({ label: item.name, value: item.id }));
    }
};
