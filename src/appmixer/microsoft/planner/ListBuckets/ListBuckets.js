'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { planId } = context.messages.in.content;

        if (!planId) {
            // The bucket dropdown depends on the plan; without one there is nothing to offer.
            return context.sendJson({ items: [] }, 'out');
        }

        const path = `/planner/plans/${encodeURIComponent(planId)}/buckets`;
        try {
            const items = context.properties.variableFetch
                ? await lib.listPageCached(context, path)
                : await lib.listPage(context, path);
            return context.sendJson({ items }, 'out');
        } catch (err) {
            if (context.properties.variableFetch) {
                return context.sendJson({ items: [] }, 'out');
            }
            throw err;
        }
    },

    bucketsToSelectArray({ items } = {}) {

        return (items || []).map(bucket => ({ label: bucket.name || bucket.id, value: bucket.id }));
    }
};
