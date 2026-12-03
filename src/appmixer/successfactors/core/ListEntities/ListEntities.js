'use strict';

const lib = require('../../lib');

// GET /odata/v2/ (service document): the entity sets the tenant exposes, custom MDF objects
// included. Private source of the Entity pickers: one request, cached for an hour per account
// (lib.listEntitySets), and an empty list instead of an error when called from the inspector, so
// the user can still type the entity name.
module.exports = {

    async receive(context) {

        try {
            const entities = await lib.listEntitySets(context);
            return context.sendJson({ result: entities, count: entities.length }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                await context.log({ step: 'entity picker source failed', error: err.message });
                return context.sendJson({ result: [], count: 0 }, 'out');
            }
            throw err;
        }
    },

    toSelectArray(msg) {

        const entities = (msg && msg.result) || [];
        return entities.map(name => ({ label: name, value: name }));
    }
};
