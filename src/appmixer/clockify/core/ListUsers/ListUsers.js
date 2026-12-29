'use strict';

const lib = require('../../lib');

// A private dynamic source for user fields: one cached page of active users of the workspace.
module.exports = lib.listSource(async context => ({
    path: lib.workspacePath(await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId), 'users'),
    params: { 'page-size': lib.PAGE_SIZE, status: 'ACTIVE' }
}), user => ({ id: user.id, name: user.name ? user.name + (user.email ? ' (' + user.email + ')' : '') : user.email }));
