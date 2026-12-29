'use strict';

const lib = require('../../lib');

// Select inputs with "Leave unchanged" / "Yes" / "No": only a chosen value is sent.
function triState(value) {

    if (value === true || value === 'true') {
        return true;
    }
    if (value === false || value === 'false') {
        return false;
    }
    return undefined;
}

function isSet(value) {

    return value !== undefined && value !== null && value !== '';
}

module.exports = {

    async receive(context) {

        const {
            propertyId, ratePlanId, dateFrom, dateTo, days, rate,
            minStayArrival, minStayThrough, maxStay, closedToArrival, closedToDeparture, stopSell
        } = context.messages.in.content;
        if (!propertyId) {
            throw new context.CancelError('Property is required!');
        }
        if (!ratePlanId) {
            throw new context.CancelError('Rate Plan is required!');
        }
        const from = lib.toDate(context, dateFrom, 'Date From');
        if (!from) {
            throw new context.CancelError('Date From is required!');
        }
        const to = lib.toDate(context, dateTo, 'Date To');

        const values = {};
        if (isSet(rate)) {
            values.rate = String(rate);
        }
        if (isSet(minStayArrival)) {
            values.min_stay_arrival = Number(minStayArrival);
        }
        if (isSet(minStayThrough)) {
            values.min_stay_through = Number(minStayThrough);
        }
        if (isSet(maxStay)) {
            values.max_stay = Number(maxStay);
        }
        const flags = {
            closed_to_arrival: closedToArrival,
            closed_to_departure: closedToDeparture,
            stop_sell: stopSell
        };
        for (const [key, value] of Object.entries(flags)) {
            const flag = triState(value);
            if (flag !== undefined) {
                values[key] = flag;
            }
        }
        if (!Object.keys(values).length) {
            throw new context.CancelError('Set at least one of Rate, Min Stay Arrival, Min Stay Through, '
                + 'Max Stay, '
                + 'Closed To Arrival, Closed To Departure or Stop Sell.');
        }

        const change = { property_id: propertyId, rate_plan_id: ratePlanId, ...values };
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
        const { data } = await lib.apiRequest(context, { method: 'POST', path: '/restrictions', data: { values: [change] } });
        return context.sendJson(lib.ariUpdateResult(context, data), 'out');
    }
};
