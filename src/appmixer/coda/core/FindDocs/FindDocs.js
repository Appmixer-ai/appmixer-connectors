'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one doc. Exported because the `out` port is dynamic.
const ITEM_SCHEMA = SCHEMAS.doc;

// GET /docs - https://coda.io/developers/apis/v1#operation/listDocs
// One page of up to 100 docs.
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { query, isOwner, folderId, workspaceId, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Docs' });
        }

        const params = {};
        if (query) params.query = query;
        if (isOwner) params.isOwner = true;
        if (folderId) params.folderId = folderId;
        if (workspaceId) params.workspaceId = workspaceId;

        const { items } = await lib.listPage(context, '/docs', params);

        if (!items.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: items });
    }
};
