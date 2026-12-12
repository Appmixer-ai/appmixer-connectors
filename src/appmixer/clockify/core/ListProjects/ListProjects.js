'use strict';

const lib = require('../../lib');

// A private dynamic source for project fields: one cached page of active projects.
module.exports = lib.listSource(async context => ({
    path: lib.workspacePath(await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId), 'projects'),
    params: { 'page-size': lib.PAGE_SIZE, archived: false, 'sort-column': 'NAME', 'sort-order': 'ASCENDING' }
}));
