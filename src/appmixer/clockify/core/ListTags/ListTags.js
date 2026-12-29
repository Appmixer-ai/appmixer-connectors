'use strict';

const lib = require('../../lib');

// A private dynamic source for tag fields: one cached page of active tags.
module.exports = lib.listSource(async context => ({
    path: lib.workspacePath(await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId), 'tags'),
    params: { 'page-size': lib.PAGE_SIZE, archived: false, 'sort-column': 'NAME', 'sort-order': 'ASCENDING' }
}));
