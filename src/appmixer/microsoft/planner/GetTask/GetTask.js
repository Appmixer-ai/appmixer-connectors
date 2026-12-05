'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { taskId, includeDetails } = context.messages.in.content;

        if (!taskId) {
            throw new context.CancelError('Task ID is required!');
        }

        const path = `/planner/tasks/${encodeURIComponent(taskId)}`;
        const { data } = await lib.request(context, { path });
        const task = lib.mapTask(data);

        if (includeDetails) {
            const { data: details } = await lib.request(context, { path: `${path}/details` });
            task.details = lib.mapEntity(details);
        }

        return context.sendJson(task, 'out');
    }
};
