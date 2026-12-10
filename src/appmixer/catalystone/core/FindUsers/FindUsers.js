'use strict';

const lib = require('../../lib');
const SCHEMAS = require('../../schemas.json');

// Output contract of one user. Exported because the out port is dynamic.
const ITEM_SCHEMA = SCHEMAS.user;

// The directory APIs do not publish a maximum page size; one page of this many users is read.
const PAGE_SIZE = 500;

// GET /provisioning/scim/Users or /provisioning/hrdp/Users (SCIM 2.0 list, startIndex + count).
// SCIM filtering is not supported by CatalystOne, so the filters run on the page that was read.
module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { directory, search, activeOnly, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Users', value: 'result' });
        }

        const basePath = lib.directoryPath(context, directory);
        const { data } = await lib.request(context, {
            path: basePath + '/Users',
            params: { startIndex: 1, count: PAGE_SIZE }
        });

        const users = lib.scimResources(data)
            .map(lib.toUser)
            .filter(user => !activeOnly || user.active !== false)
            .filter(user => !search || lib.matchesText(search, [
                user.userName,
                user.displayName,
                user.name && user.name.formatted,
                ...(Array.isArray(user.emails) ? user.emails.map(email => email && email.value) : [])
            ]));

        if (!users.length) {
            return context.sendJson({}, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: users });
    }
};
