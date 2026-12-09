'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { bookingId } = context.messages.in.content;
        if (!bookingId) {
            throw new context.CancelError('Booking ID is required!');
        }
        const { data } = await lib.apiRequest(context, { path: '/bookings/' + encodeURIComponent(bookingId) });
        return context.sendJson(lib.flatten(data.data), 'out');
    }
};
