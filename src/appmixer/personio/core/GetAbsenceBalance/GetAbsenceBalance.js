'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { personId } = context.messages.in.content;
        if (lib.isEmpty(personId)) {
            throw new context.CancelError('Person ID is required!');
        }
        const id = lib.requireId(context, personId, 'Person ID');

        // v2 has no balance endpoint; the v1 Personnel Data API accepts the same access token and
        // person IDs (person ID = employee ID).
        const { data } = await lib.request(context, { path: '/v1/company/employees/' + id + '/absences/balance' });
        const items = data && Array.isArray(data.data) ? data.data : [];
        const balances = items.map(item => lib.compact({
            id: lib.isEmpty(item.id) ? undefined : String(item.id),
            name: item.name,
            category: item.category,
            balance: item.balance,
            available_balance: item.available_balance
        }));
        return context.sendJson({ personId: decodeURIComponent(id), balances, count: balances.length }, 'out');
    }
};
