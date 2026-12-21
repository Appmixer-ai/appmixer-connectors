'use strict';

const lib = require('../../lib');

// A private dynamic source for client fields: one cached page of active clients.
module.exports = lib.listSource(async context => ({
    path: lib.workspacePath(await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId), 'clients'),
    params: { 'page-size': lib.PAGE_SIZE, archived: false }
}));
