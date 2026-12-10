'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { bounceId } = context.messages.in.content;

        if (!bounceId) {
            throw new context.CancelError('Bounce ID is required!');
        }

        const data = await lib.request(context, {
            method: 'PUT',
            path: `/bounces/${encodeURIComponent(String(bounceId).trim())}/activate`
        });

        return context.sendJson(data.Bounce || {}, 'out');
    }
};
