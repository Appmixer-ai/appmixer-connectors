'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['rate_plan_id', 'date'],
    properties: {
        rate_plan_id: {
            type: 'string',
            title: 'Rate Plan ID',
            example: 'bab451e7-9ab1-4cc4-aa16-107bf7bbabb2'
        },
        date: {
            type: 'string',
            title: 'Date',
            example: '2026-12-10'
        },
        rate: {
            type: 'string',
            title: 'Rate',
            example: '120.00'
        },
        availability: {
            type: 'integer',
            title: 'Availability',
            example: 5
        },
        min_stay_arrival: {
            type: 'integer',
            title: 'Min Stay Arrival',
            example: 1
        },
        min_stay_through: {
            type: 'integer',
            title: 'Min Stay Through',
            example: 1
        },
        max_stay: {
            type: 'integer',
            title: 'Max Stay',
            example: 0
        },
        closed_to_arrival: {
            type: 'boolean',
            title: 'Closed To Arrival',
            example: false
        },
        closed_to_departure: {
            type: 'boolean',
            title: 'Closed To Departure',
            example: false
        },
        stop_sell: {
            type: 'boolean',
            title: 'Stop Sell',
            example: false
        },
        stop_sell_manual: {
            type: 'boolean',
            title: 'Stop Sell Manual',
            example: false
        },
        availability_offset: {
            type: 'integer',
            title: 'Availability Offset',
            example: 0
        },
        max_availability: {
            type: 'integer',
            title: 'Max Availability',
            example: 10
        },
        max_sell: {
            type: 'integer',
            title: 'Max Sell',
            example: 10
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const { propertyId, ratePlanId, dateFrom, dateTo, restrictions, outputType } = context.messages.in.content;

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
        const values = restrictions ? lib.normalizeMultiselectInput(restrictions, context, 'Values') : [];
        if (!values.length) {
            throw new context.CancelError('Values is required!');
        }
        const params = {
            'filter[property_id]': propertyId,
            'filter[date][gte]': from,
            'filter[date][lte]': to,
            'filter[restrictions]': values.join(',')
        };
        const { data } = await lib.apiRequest(context, { path: '/restrictions', params });
        // { rate_plan_id: { date: { values } } } flattened into one row per rate plan and date.
        const records = [];
        for (const [ratePlan, dates] of Object.entries((data && data.data) || {})) {
            if (ratePlanId && ratePlan !== ratePlanId) {
                continue;
            }
            for (const [date, dayValues] of Object.entries(dates || {})) {
                records.push({ rate_plan_id: ratePlan, date, ...(dayValues || {}) });
            }
        }

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
