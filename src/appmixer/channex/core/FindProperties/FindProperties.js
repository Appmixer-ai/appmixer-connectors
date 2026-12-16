'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'title', 'currency'],
    properties: {
        id: {
            type: 'string',
            title: 'Property ID',
            example: '716305c4-561a-4561-a187-7f5b8aeb5920'
        },
        title: {
            type: 'string',
            title: 'Title',
            example: 'Demo Hotel'
        },
        currency: {
            type: 'string',
            title: 'Currency',
            example: 'GBP'
        },
        property_type: {
            type: 'string',
            title: 'Property Type',
            example: 'hotel'
        },
        timezone: {
            type: 'string',
            title: 'Timezone',
            example: 'Europe/London'
        },
        email: {
            type: 'string',
            title: 'Email',
            example: 'reservations@demohotel.com'
        },
        phone: {
            type: 'string',
            title: 'Phone',
            example: '+44 20 7946 0000'
        },
        country: {
            type: 'string',
            title: 'Country',
            example: 'GB'
        },
        state: {
            type: 'string',
            title: 'State',
            example: 'England'
        },
        city: {
            type: 'string',
            title: 'City',
            example: 'London'
        },
        address: {
            type: 'string',
            title: 'Address',
            example: '1 King Street'
        },
        zip_code: {
            type: 'string',
            title: 'ZIP Code',
            example: 'SW1A 1AA'
        },
        is_active: {
            type: 'boolean',
            title: 'Active',
            example: true
        },
        acc_channels_count: {
            type: 'integer',
            title: 'Channels Count',
            example: 0
        },
        min_stay_type: {
            type: 'string',
            title: 'Min Stay Type',
            example: 'both'
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { title, city, country, outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Properties', value: 'result' });
        }

        // One page with the API's maximum page size; Find components do not paginate.
        const params = { 'pagination[page]': 1, 'pagination[limit]': 100, 'order[title]': 'asc' };
        if (title) {
            params['filter[title]'] = title;
        }
        if (city) {
            params['filter[city]'] = city;
        }
        if (country) {
            params['filter[country]'] = country;
        }
        const { data } = await lib.apiRequest(context, { path: '/properties', params });
        const records = (data.data || []).map(lib.flatten);

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
