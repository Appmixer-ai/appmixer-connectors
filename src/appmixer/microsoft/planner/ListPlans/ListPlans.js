'use strict';

const lib = require('../lib');

const PATH = '/me/planner/plans';

module.exports = {

    async receive(context) {

        try {
            const items = context.properties.variableFetch
                ? await lib.listPageCached(context, PATH)
                : await lib.listPage(context, PATH);
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.variableFetch) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    plansToSelectArray({ items } = {}) {

        return (items || []).map(plan => ({ label: plan.title || plan.id, value: plan.id }));
    }
};
