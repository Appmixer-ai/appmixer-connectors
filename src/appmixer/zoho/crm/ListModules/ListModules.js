'use strict';

const records = require('../records');

const toOptions = modules => (modules || [])
    // eslint-disable-next-line camelcase
    .map(({ plural_label, api_name }) => ({ label: plural_label || api_name, value: api_name }));

/**
 * Source of the Module inputs: the modules of the connected organization, custom ones included.
 */
module.exports = {

    async receive(context) {

        try {
            const modules = await records.getModules(context);
            return await context.sendJson({ result: modules }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ result: [] }, 'out');
            }
            throw err;
        }
    },

    toSelectArray({ result } = {}) {

        return toOptions(result);
    },

    toCreatableSelectArray({ result = [] } = {}) {

        return toOptions(result.filter(module => module.creatable));
    },

    toEditableSelectArray({ result = [] } = {}) {

        return toOptions(result.filter(module => module.editable));
    },

    toDeletableSelectArray({ result = [] } = {}) {

        return toOptions(result.filter(module => module.deletable));
    }
};
