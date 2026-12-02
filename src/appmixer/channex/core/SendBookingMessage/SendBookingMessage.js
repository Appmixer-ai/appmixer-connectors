'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { bookingId, message } = context.messages.in.content;
        if (!bookingId) {
            throw new context.CancelError('Booking ID is required!');
        }
        if (!message) {
            throw new context.CancelError('Message is required!');
        }
        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: '/bookings/' + encodeURIComponent(bookingId) + '/messages',
            data: { message: { message } }
        });
        return context.sendJson(lib.flatten(data.data), 'out');
    }
};
