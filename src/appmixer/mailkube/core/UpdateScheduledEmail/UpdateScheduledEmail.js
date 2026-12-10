'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { id, scheduledAt, batchId } = context.messages.in.content;

        if (!id) {
            throw new context.CancelError('Scheduled Email ID is required!');
        }
        if (!scheduledAt) {
            throw new context.CancelError('Schedule At is required!');
        }

        await lib.request(context, {
            method: 'PATCH',
            path: `/scheduled-emails/${lib.emailIdSegment(context, id)}`,
            data: lib.compact({
                scheduled_at: lib.isoInstant(context, scheduledAt, 'Schedule At'),
                batch_id: batchId
            })
        });

        return context.sendJson({}, 'out');
    }
};
