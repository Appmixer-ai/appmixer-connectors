'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one entry. Exported because the out port is dynamic.
const ITEM_SCHEMA = SCHEMAS.entry;

// GET /spaces/{space_id}/environments/{environment_id}/entries
// One page of up to 1000 entries, most recently updated first.
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            environmentId, contentTypeId, query, updatedAfter, searchParameters, outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Entries' });
        }

        const envId = lib.environmentId(context, environmentId);
        const params = {
            ...lib.kvToObject(searchParameters),
            ...lib.compact({
                content_type: contentTypeId ? lib.requireId(context, contentTypeId, 'Content Type') : undefined,
                query,
                'sys.updatedAt[gte]': updatedAfter ? new Date(updatedAfter).toISOString() : undefined
            }),
            order: '-sys.updatedAt'
        };

        const { items } = await lib.listPage(context, '/environments/' + envId + '/entries', params);

        if (!items.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: items.map(lib.toEntry) });
    }
};
