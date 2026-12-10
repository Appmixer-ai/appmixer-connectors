'use strict';

const lib = require('../../lib');
const schemas = require('../../schemas.json');

// GET /odata/v2/<Entity>(<key>)?$select&$expand
// The output fields come from the entity's $metadata (also used by New or Updated Record).
const ITEM_SCHEMA = schemas.generic;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { entity, key, select, expand } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            const entityFields = await lib.entityItemSchema(context, entity);
            return lib.getRecordPortOptions(context, { ...ITEM_SCHEMA.properties, ...entityFields });
        }

        const entitySet = lib.entitySetName(context, entity);
        if (key === undefined || key === null || String(key).trim() === '') {
            throw new context.CancelError('Key is required!');
        }
        const record = await lib.getEntity(context, entitySet, lib.keyPredicate(context, key), {
            select: lib.fieldList(context, select, 'Select Fields'),
            expand: lib.fieldList(context, expand, 'Expand')
        });
        return context.sendJson(lib.cleanRecord(record), 'out');
    }
};
