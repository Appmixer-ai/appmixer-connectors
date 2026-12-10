'use strict';

const lib = require('../../lib');
const schemas = require('../../schemas.json');

// GET /odata/v2/<Entity>?$filter&$select&$expand&$orderby&$top (+ asOfDate / fromDate / toDate).
// One page of up to 1000 records, the OData V2 maximum.
const PAGE_SIZE = lib.MAX_PAGE_SIZE;

// Any entity: the fields come from the entity's $metadata when the output port is built, so the
// static contract has no fixed properties.
const ITEM_SCHEMA = schemas.generic;

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { entity, filter, select, expand, orderBy, asOfDate, fromDate, toDate, outputType } =
            context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            const entityFields = await lib.entityItemSchema(context, entity);
            return lib.getOutputPortOptions(
                context,
                outputType,
                { ...ITEM_SCHEMA.properties, ...entityFields },
                { label: 'Records', value: 'result' }
            );
        }

        if (!entity) {
            throw new context.CancelError('Entity is required!');
        }
        const entitySet = lib.entitySetName(context, entity);
        const records = await lib.queryEntity(context, entitySet, {
            filter: lib.andFilters(filter),
            select: lib.fieldList(context, select, 'Select Fields'),
            expand: lib.fieldList(context, expand, 'Expand'),
            orderby: lib.fieldList(context, orderBy, 'Order By'),
            top: PAGE_SIZE,
            ...lib.effectiveDating(context, { asOfDate, fromDate, toDate })
        });

        if (!records.length) {
            return context.sendJson({ entity: entitySet, filter: filter || '' }, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records: records.map(lib.cleanRecord) });
    }
};
