'use strict';

const lib = require('../../lib');

// Templates of a domain (GET /v3/{domain_name}/templates, one page of 100) for the Template field.
module.exports = {

    async receive(context) {

        const { domain } = context.messages.in.content || {};
        if (lib.isEmpty(domain)) {
            // The Domain field is still empty in the inspector: nothing to offer yet.
            return context.sendJson({ result: [], count: 0 }, 'out');
        }
        const path = '/v3/' + lib.requireSegment(context, domain, 'Domain') + '/templates';
        return lib.sendSourceItems(context, path, { limit: 100 }, (data) => {
            return (Array.isArray(data.items) ? data.items : []).map(item => lib.compact({
                name: item.name,
                description: item.description
            }));
        });
    },

    toSelectArray({ result = [] }) {

        return result.map(item => ({ label: item.name, value: item.name }));
    }
};
