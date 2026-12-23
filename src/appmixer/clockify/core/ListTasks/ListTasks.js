'use strict';

const lib = require('../../lib');

// A private dynamic source for task fields: one cached page of active tasks of the selected project.
// Without a project there is nothing to list.
const source = lib.listSource(async context => {

    const { projectId } = context.messages.in.content;
    if (!projectId) {
        throw new context.CancelError('Project is required!');
    }
    return {
        path: lib.workspacePath(await lib.resolveWorkspaceId(context, context.messages.in.content.workspaceId), 'projects', projectId, 'tasks'),
        params: { 'page-size': lib.PAGE_SIZE, 'is-active': true, 'sort-column': 'NAME', 'sort-order': 'ASCENDING' }
    };
});

module.exports = source;
