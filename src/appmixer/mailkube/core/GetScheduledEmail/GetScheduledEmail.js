'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { id } = context.messages.in.content;

        if (!id) {
            throw new context.CancelError('Scheduled Email ID is required!');
        }

        const { data } = await lib.request(context, {
            path: `/scheduled-emails/${lib.emailIdSegment(context, id)}`
        });

        return context.sendJson(data, 'out');
    }
};
