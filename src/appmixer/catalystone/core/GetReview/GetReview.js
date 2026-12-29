'use strict';

const lib = require('../../lib');

// GET /performance/reviews/{review-id}[?embed=employee,reviewCycle]
module.exports = {

    async receive(context) {

        const { reviewId, includeDetails } = context.messages.in.content;

        if (!reviewId) {
            throw new context.CancelError('Review ID is required!');
        }

        const id = lib.requireId(context, reviewId, 'Review ID');
        const { data } = await lib.request(context, {
            path: `/performance/reviews/${id}`,
            params: { embed: includeDetails ? 'employee,reviewCycle' : undefined }
        });

        return context.sendJson(data, 'out');
    }
};
