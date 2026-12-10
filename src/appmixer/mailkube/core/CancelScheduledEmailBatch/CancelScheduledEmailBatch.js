'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { batchId } = context.messages.in.content;

        if (!batchId) {
            throw new context.CancelError('Batch ID is required!');
        }

        // The count is the only sign that the batch matched anything: an unknown batch is not a 404.
        const { data } = await lib.request(context, {
            method: 'DELETE',
            path: `/scheduled-emails/batches/${lib.batchIdSegment(context, batchId)}`
        });

        return context.sendJson(data, 'out');
    }
};
