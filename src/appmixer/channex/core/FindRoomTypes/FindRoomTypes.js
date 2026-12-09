'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'title'],
    properties: {
        id: {
            type: 'string',
            title: 'Room Type ID',
            example: '994d1375-dbbd-4072-8724-b2ab32ce781b'
        },
        title: {
            type: 'string',
            title: 'Title',
            example: 'Standard Double'
        },
        property_id: {
            type: 'string',
            title: 'Property ID',
            example: '716305c4-561a-4561-a187-7f5b8aeb5920'
        },
        count_of_rooms: {
            type: 'integer',
            title: 'Count Of Rooms',
            example: 10
        },
        occ_adults: {
            type: 'integer',
            title: 'Max Adults',
            example: 2
        },
        occ_children: {
            type: 'integer',
            title: 'Max Children',
            example: 1
        },
        occ_infants: {
            type: 'integer',
            title: 'Max Infants',
            example: 1
        },
        default_occupancy: {
            type: 'integer',
            title: 'Default Occupancy',
            example: 2
        },
        room_kind: {
            type: 'string',
            title: 'Room Kind',
            example: 'room'
        },
        position: {
            type: 'integer',
            title: 'Position',
            example: 0
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { propertyId, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Room Types', value: 'result' });
        }

        if (!propertyId) {
            throw new context.CancelError('Property is required!');
        }
        const params = { 'filter[property_id]': propertyId, 'pagination[page]': 1, 'pagination[limit]': 100, 'order[title]': 'asc' };
        const { data } = await lib.apiRequest(context, { path: '/room_types', params });
        const records = (data.data || []).map(lib.flatten);

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
