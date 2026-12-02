'use strict';

const lib = require('../../lib');
const schemas = require('../../schemas.json');

// The out port is built by Get Record from the entity's $metadata; any entity, no fixed fields.
const ITEM_SCHEMA = schemas.generic;

// Polls GET /odata/v2/<Entity>?$filter=<timestamp> ge <cursor>, oldest first, deduplicated on the
// record key + timestamp. Effective-dated entities return the slice effective today (SAP's
// default asOfDate); a change of another slice returns that current slice.
const spec = (context) => {

    const { entity, timestampField, filter, select } = context.properties;
    const entitySet = lib.entitySetName(context, entity);
    const field = timestampField ? String(timestampField).trim() : 'lastModifiedDateTime';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) {
        throw new context.CancelError(`Timestamp Property must be a property name, got "${timestampField}".`);
    }
    const selected = lib.fieldList(context, select, 'Select Fields');
    const fields = selected ? selected.split(',') : null;
    if (fields && !fields.includes(field)) {
        fields.push(field);
    }
    return {
        entity: entitySet,
        field,
        filter: lib.andFilters(filter),
        query: fields ? { select: fields.join(',') } : {},
        map: lib.cleanRecord
    };
};

module.exports = {

    ITEM_SCHEMA,

    async tick(context) {

        if (!context.properties.entity) {
            throw new context.CancelError('Entity is required!');
        }
        if (!lib.isPollDue(context.state, context.properties.pollingInterval)) {
            return;
        }
        return lib.withTickLock(context, () => lib.pollByTimestamp(context, spec(context)));
    },

    async test(context) {

        const { entity, field, filter, query, map } = spec(context);
        const record = await lib.fetchNewest(context, entity, field, filter, query);
        if (!record) {
            throw new context.CancelError(`No ${entity} record matches the trigger settings. Create or change one to get test data.`);
        }
        return context.sendJson(map(record), 'out');
    }
};
