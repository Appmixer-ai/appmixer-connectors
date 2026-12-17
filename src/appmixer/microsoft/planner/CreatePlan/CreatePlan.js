'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { groupId, title } = context.messages.in.content;

        if (!groupId) {
            throw new context.CancelError('Group is required!');
        }
        if (!title) {
            throw new context.CancelError('Title is required!');
        }

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/planner/plans',
            data: {
                container: { url: `${lib.API_BASE_URL}/groups/${encodeURIComponent(groupId)}` },
                title
            }
        });

        return context.sendJson(lib.mapEntity(data), 'out');
    }
};
