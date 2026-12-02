'use strict';

const lib = require('../../lib');

// POST /projectBank/projects  (ProjectRequest: projectName and from are required)
module.exports = {

    async receive(context) {

        const { projectName, from, to, customerName, description, projectCategory } = context.messages.in.content;

        if (!projectName) {
            throw new context.CancelError('Project Name is required!');
        }
        if (!from) {
            throw new context.CancelError('Start Month is required!');
        }

        const body = lib.projectRequestBody(context, {
            projectName, from, to, customerName, description, projectCategory
        });
        const { data } = await lib.request(context, { method: 'POST', path: '/projectBank/projects', data: body });

        return context.sendJson(data, 'out');
    }
};
