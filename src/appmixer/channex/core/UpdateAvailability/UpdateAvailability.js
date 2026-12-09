'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { propertyId, roomTypeId, dateFrom, dateTo, days, availability } = context.messages.in.content;
        if (!propertyId) {
            throw new context.CancelError('Property is required!');
        }
        if (!roomTypeId) {
            throw new context.CancelError('Room Type is required!');
        }
        const from = lib.toDate(context, dateFrom, 'Date From');
        if (!from) {
            throw new context.CancelError('Date From is required!');
        }
        if (availability === undefined || availability === null || availability === '') {
            throw new context.CancelError('Availability is required!');
        }
        const to = lib.toDate(context, dateTo, 'Date To');
        const change = { property_id: propertyId, room_type_id: roomTypeId, availability: Number(availability) };
        if (to && to !== from) {
            change.date_from = from;
            change.date_to = to;
        } else {
            change.date = from;
        }
        const weekdays = days ? lib.normalizeMultiselectInput(days, context, 'Days Of Week') : [];
        if (weekdays.length) {
            change.days = weekdays;
        }
        const { data } = await lib.apiRequest(context, { method: 'POST', path: '/availability', data: { values: [change] } });
        return context.sendJson(lib.ariUpdateResult(context, data), 'out');
    }
};
