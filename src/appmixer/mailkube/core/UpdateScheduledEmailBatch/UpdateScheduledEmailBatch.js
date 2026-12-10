'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { batchId, scheduledAt } = context.messages.in.content;

        if (!batchId) {
            throw new context.CancelError('Batch ID is required!');
        }
        if (!scheduledAt) {
            throw new context.CancelError('Schedule At is required!');
        }

        // The count is the only sign that the batch matched anything: an unknown batch is not a 404.
        const { data } = await lib.request(context, {
            method: 'PATCH',
            path: `/scheduled-emails/batches/${lib.batchIdSegment(context, batchId)}`,
            data: { scheduled_at: lib.isoInstant(context, scheduledAt, 'Schedule At') }
        });

        return context.sendJson(data, 'out');
    }
};
