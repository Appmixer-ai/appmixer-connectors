'use strict';

const lib = require('../lib');

// Microsoft 365 groups the user is a member of. Planner plans live in these groups.
const PATH = '/me/memberOf/microsoft.graph.group';
const OPTIONS = {
    params: {
        '$filter': "groupTypes/any(c:c eq 'Unified')",
        '$count': 'true',
        '$select': 'id,displayName',
        '$top': 999
    },
    // The OData cast and $filter on memberOf are advanced queries.
    headers: { 'ConsistencyLevel': 'eventual' }
};

module.exports = {

    async receive(context) {

        try {
            const items = context.properties.variableFetch
                ? await lib.listPageCached(context, PATH, OPTIONS)
                : await lib.listPage(context, PATH, OPTIONS);
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.variableFetch) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    groupsToSelectArray({ items } = {}) {

        return (items || []).map(group => ({ label: group.displayName || group.id, value: group.id }));
    }
};
