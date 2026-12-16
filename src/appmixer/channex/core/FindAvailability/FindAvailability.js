'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['room_type_id', 'date', 'availability'],
    properties: {
        room_type_id: {
            type: 'string',
            title: 'Room Type ID',
            example: '994d1375-dbbd-4072-8724-b2ab32ce781b'
        },
        date: {
            type: 'string',
            title: 'Date',
            example: '2026-12-10'
        },
        availability: {
            type: 'integer',
            title: 'Availability',
            example: 5
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { propertyId, roomTypeId, dateFrom, dateTo, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Rows', value: 'result' });
        }

        if (!propertyId) {
            throw new context.CancelError('Property is required!');
        }
        const from = lib.toDate(context, dateFrom, 'Date From');
        const to = lib.toDate(context, dateTo, 'Date To');
        if (!from) {
            throw new context.CancelError('Date From is required!');
        }
        if (!to) {
            throw new context.CancelError('Date To is required!');
        }
        const params = { 'filter[property_id]': propertyId, 'filter[date][gte]': from, 'filter[date][lte]': to };
        const { data } = await lib.apiRequest(context, { path: '/availability', params });
        // { room_type_id: { date: availability } } flattened into one row per room type and date.
        const records = [];
        for (const [roomType, dates] of Object.entries((data && data.data) || {})) {
            if (roomTypeId && roomType !== roomTypeId) {
                continue;
            }
            for (const [date, availability] of Object.entries(dates || {})) {
                records.push({ room_type_id: roomType, date, availability });
            }
        }

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
