'use strict';

const lib = require('../../lib');

// GET /projectBank/projects/{projectId}
module.exports = {

    async receive(context) {

        const { projectId } = context.messages.in.content;

        if (!projectId) {
            throw new context.CancelError('Project ID is required!');
        }

        const id = lib.requireId(context, projectId, 'Project ID');
        const { data } = await lib.request(context, { path: `/projectBank/projects/${id}` });

        return context.sendJson(data, 'out');
    }
};
