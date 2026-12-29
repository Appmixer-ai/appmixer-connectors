'use strict';

const lib = require('../../lib');

// PUT /projectBank/projects/{projectId} replaces the whole project, so the current project is
// read first (GET) and the filled-in inputs are merged over it.
module.exports = {

    async receive(context) {

        const {
            projectId, projectName, from, to, customerName, description, projectCategory, archived
        } = context.messages.in.content;

        if (!projectId) {
            throw new context.CancelError('Project ID is required!');
        }

        const id = lib.requireId(context, projectId, 'Project ID');
        const path = `/projectBank/projects/${id}`;
        const { data: current } = await lib.request(context, { path });

        const body = lib.projectRequestBody(context, {
            projectName, from, to, customerName, description, projectCategory, archived
        }, current || {});
        await lib.request(context, { method: 'PUT', path, data: body });

        return context.sendJson({}, 'out');
    }
};
