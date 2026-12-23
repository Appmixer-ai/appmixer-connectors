'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one group. Exported because the out port is dynamic.
const ITEM_SCHEMA = SCHEMAS.group;

// The directory APIs do not publish a maximum page size; one page of this many groups is read.
const PAGE_SIZE = 500;

// GET /provisioning/scim/Groups or /provisioning/hrdp/Groups (SCIM 2.0 list, startIndex + count).
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { directory, search, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Groups', value: 'result' });
        }

        const basePath = lib.directoryPath(context, directory);
        const { data } = await lib.request(context, {
            path: basePath + '/Groups',
            params: { startIndex: 1, count: PAGE_SIZE }
        });

        const groups = lib.scimResources(data)
            .filter(group => !search || lib.matchesText(search, [group.displayName]));

        if (!groups.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: groups });
    }
};
