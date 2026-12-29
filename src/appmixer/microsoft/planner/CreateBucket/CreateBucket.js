'use strict';

const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { planId, name } = context.messages.in.content;

        if (!planId) {
            throw new context.CancelError('Plan is required!');
        }
        if (!name) {
            throw new context.CancelError('Name is required!');
        }

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/planner/buckets',
            data: { planId, name }
        });

        return context.sendJson(lib.mapEntity(data), 'out');
    }
};
