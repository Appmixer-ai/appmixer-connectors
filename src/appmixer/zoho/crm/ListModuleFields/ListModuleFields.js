'use strict';

const records = require('../records');

const toOptions = fields => (fields || []).map(field => ({
    label: field.display_label || field.field_label || field.api_name,
    value: field.api_name
}));

/**
 * Source of the field inputs: the fields of the selected module, custom ones included.
 */
module.exports = {

    async receive(context) {

        const { module: moduleName } = context.messages.in.content;

        try {
            records.assertModule(context, moduleName);
            const fields = await records.getFields(context, moduleName);
            return await context.sendJson({ result: fields }, 'out');
        } catch (err) {
            if (context.properties.isSource) {
                return context.sendJson({ result: [] }, 'out');
            }
            throw err;
        }
    },

    toCreatableSelectArray({ result = [] } = {}) {

        return toOptions(result.filter(field => field.operation_type?.api_create !== false));
    },

    toUpdatableSelectArray({ result = [] } = {}) {

        return toOptions(result.filter(field => field.operation_type?.api_update !== false));
    },

    toFilterSelectArray({ result = [] } = {}) {

        return toOptions(result.filter(field => field.filterable !== false));
    }
};
