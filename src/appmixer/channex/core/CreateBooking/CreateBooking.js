'use strict';

const lib = require('../../lib');

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The nights of a stay as YYYY-MM-DD, arrival included, departure excluded.
 */
function stayDates(arrival, departure) {

    const dates = [];
    const end = Date.parse(departure + 'T00:00:00Z');
    for (let time = Date.parse(arrival + 'T00:00:00Z'); time < end; time += DAY_MS) {
        dates.push(new Date(time).toISOString().slice(0, 10));
    }
    return dates;
}

module.exports = {

    stayDates,

    async receive(context) {

        const {
            propertyId, roomTypeId, ratePlanId, arrivalDate, departureDate, currency, pricePerNight,
            adults, children, infants, customerName, customerSurname, customerEmail, customerPhone,
            otaName, otaReservationCode, notes
        } = context.messages.in.content;

        const required = {
            'Property': propertyId,
            'Room Type': roomTypeId,
            'Rate Plan': ratePlanId,
            'Currency': currency,
            'Price Per Night': pricePerNight,
            'Customer First Name': customerName,
            'Customer Last Name': customerSurname
        };
        for (const [name, value] of Object.entries(required)) {
            if (value === undefined || value === null || value === '') {
                throw new context.CancelError(name + ' is required!');
            }
        }
        if (!adults) {
            throw new context.CancelError('Adults is required!');
        }
        const arrival = lib.toDate(context, arrivalDate, 'Arrival Date');
        const departure = lib.toDate(context, departureDate, 'Departure Date');
        if (!arrival) {
            throw new context.CancelError('Arrival Date is required!');
        }
        if (!departure) {
            throw new context.CancelError('Departure Date is required!');
        }
        const nights = stayDates(arrival, departure);
        if (!nights.length) {
            throw new context.CancelError('Departure Date must be after Arrival Date.');
        }

        const customer = { name: customerName, surname: customerSurname };
        if (customerEmail) {
            customer.mail = customerEmail;
        }
        if (customerPhone) {
            customer.phone = customerPhone;
        }
        const booking = {
            property_id: propertyId,
            arrival_date: arrival,
            departure_date: departure,
            ota_name: otaName || 'Offline',
            currency,
            customer,
            rooms: [{
                room_type_id: roomTypeId,
                rate_plan_id: ratePlanId,
                days: nights.reduce((days, date) => {
                    days[date] = String(pricePerNight);
                    return days;
                }, {}),
                occupancy: {
                    adults: Number(adults),
                    children: Number(children || 0),
                    infants: Number(infants || 0)
                }
            }]
        };
        if (otaReservationCode) {
            booking.ota_reservation_code = otaReservationCode;
        }
        if (notes) {
            booking.notes = notes;
        }
        const { data } = await lib.apiRequest(context, { method: 'POST', path: '/bookings', data: { booking } });
        return context.sendJson(lib.flatten(data.data), 'out');
    }
};
