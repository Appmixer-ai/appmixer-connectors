'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { reviewId, reply } = context.messages.in.content;
        if (!reviewId) {
            throw new context.CancelError('Review ID is required!');
        }
        if (!reply) {
            throw new context.CancelError('Reply is required!');
        }
        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: '/reviews/' + encodeURIComponent(reviewId) + '/reply',
            data: { reply: { reply } }
        });
        const review = data && data.data ? lib.flatten(data.data) : {};
        return context.sendJson({ id: reviewId, ...review }, 'out');
    }
};
