'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'title'],
    properties: {
        id: {
            type: 'string',
            title: 'Rate Plan ID',
            example: 'bab451e7-9ab1-4cc4-aa16-107bf7bbabb2'
        },
        title: {
            type: 'string',
            title: 'Title',
            example: 'Best Available Rate'
        },
        property_id: {
            type: 'string',
            title: 'Property ID',
            example: '716305c4-561a-4561-a187-7f5b8aeb5920'
        },
        room_type_id: {
            type: 'string',
            title: 'Room Type ID',
            example: '994d1375-dbbd-4072-8724-b2ab32ce781b'
        },
        currency: {
            type: 'string',
            title: 'Currency',
            example: 'GBP'
        },
        sell_mode: {
            type: 'string',
            title: 'Sell Mode',
            example: 'per_room'
        },
        rate_mode: {
            type: 'string',
            title: 'Rate Mode',
            example: 'manual'
        },
        meal_type: {
            type: 'string',
            title: 'Meal Type',
            example: 'room_only'
        },
        options: {
            type: 'array',
            title: 'Occupancy Options',
            items: {
                type: 'object',
                properties: {
                    occupancy: {
                        type: 'integer',
                        title: 'Occupancy',
                        example: 2
                    },
                    is_primary: {
                        type: 'boolean',
                        title: 'Primary',
                        example: true
                    },
                    rate: {
                        type: 'string',
                        title: 'Rate',
                        example: '120.00'
                    }
                }
            },
            example: [
                {
                    occupancy: 2,
                    is_primary: true,
                    rate: '120.00'
                }
            ]
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { propertyId, roomTypeId, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Rate Plans', value: 'result' });
        }

        if (!propertyId) {
            throw new context.CancelError('Property is required!');
        }
        const params = { 'filter[property_id]': propertyId, 'pagination[page]': 1, 'pagination[limit]': 100, 'order[title]': 'asc' };
        if (roomTypeId) {
            params['filter[room_type_id]'] = roomTypeId;
        }
        const { data } = await lib.apiRequest(context, { path: '/rate_plans', params });
        const records = (data.data || []).map(lib.flatten);

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
