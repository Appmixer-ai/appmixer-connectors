'use strict';

const lib = require('../../lib');

// The output contract of ONE item (the port is dynamic, see lib.getOutputPortOptions).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['id', 'property_id', 'status', 'arrival_date', 'departure_date'],
    properties: {
        id: {
            type: 'string',
            title: 'Booking ID',
            example: '1e2a0f1c-7a3e-4f8b-9d0c-2b5f6e7a8c9d'
        },
        booking_id: {
            type: 'string',
            title: 'Booking ID (Booking)',
            example: '1e2a0f1c-7a3e-4f8b-9d0c-2b5f6e7a8c9d'
        },
        revision_id: {
            type: 'string',
            title: 'Revision ID',
            example: '80b3b60c-5e24-45c5-ad1b-da67cd704093'
        },
        property_id: {
            type: 'string',
            title: 'Property ID',
            example: '716305c4-561a-4561-a187-7f5b8aeb5920'
        },
        status: {
            type: 'string',
            title: 'Status',
            example: 'new'
        },
        ota_name: {
            type: 'string',
            title: 'OTA Name',
            example: 'BookingCom'
        },
        ota_reservation_code: {
            type: 'string',
            title: 'OTA Reservation Code',
            example: '4874110092'
        },
        unique_id: {
            type: 'string',
            title: 'Unique ID',
            example: 'BDC-4874110092'
        },
        channel_id: {
            type: 'string',
            title: 'Channel ID',
            example: 'e990a463-9524-41ec-b741-d19fcd024e06'
        },
        arrival_date: {
            type: 'string',
            title: 'Arrival Date',
            example: '2026-12-10'
        },
        departure_date: {
            type: 'string',
            title: 'Departure Date',
            example: '2026-12-12'
        },
        arrival_hour: {
            type: 'string',
            title: 'Arrival Hour',
            example: '15:00'
        },
        amount: {
            type: 'string',
            title: 'Amount',
            example: '240.00'
        },
        currency: {
            type: 'string',
            title: 'Currency',
            example: 'GBP'
        },
        acknowledge_status: {
            type: 'string',
            title: 'Acknowledge Status',
            example: 'pending'
        },
        is_crs_revision: {
            type: 'boolean',
            title: 'CRS Revision',
            example: false
        },
        notes: {
            type: 'string',
            title: 'Notes',
            example: 'Late arrival'
        },
        payment_collect: {
            type: 'string',
            title: 'Payment Collect',
            example: 'property'
        },
        payment_type: {
            type: 'string',
            title: 'Payment Type',
            example: 'credit_card'
        },
        ota_commission: {
            type: 'string',
            title: 'OTA Commission',
            example: '36.00'
        },
        inserted_at: {
            type: 'string',
            format: 'date-time',
            title: 'Received At',
            example: '2026-11-30T17:45:00.000000'
        },
        customer: {
            type: 'object',
            title: 'Customer',
            required: ['name', 'surname'],
            properties: {
                name: {
                    type: 'string',
                    title: 'Customer.Name',
                    example: 'Jane'
                },
                surname: {
                    type: 'string',
                    title: 'Customer.Surname',
                    example: 'Doe'
                },
                mail: {
                    type: 'string',
                    title: 'Customer.Email',
                    example: 'jane.doe@example.com'
                },
                phone: {
                    type: 'string',
                    title: 'Customer.Phone',
                    example: '+44 7700 900123'
                },
                country: {
                    type: 'string',
                    title: 'Customer.Country',
                    example: 'GB'
                },
                city: {
                    type: 'string',
                    title: 'Customer.City',
                    example: 'London'
                },
                address: {
                    type: 'string',
                    title: 'Customer.Address',
                    example: '10 Downing Street'
                },
                zip: {
                    type: 'string',
                    title: 'Customer.ZIP',
                    example: 'SW1A 2AA'
                },
                language: {
                    type: 'string',
                    title: 'Customer.Language',
                    example: 'en'
                }
            }
        },
        occupancy: {
            type: 'object',
            title: 'Occupancy',
            required: ['adults', 'children', 'infants'],
            properties: {
                adults: {
                    type: 'integer',
                    title: 'Occupancy.Adults',
                    example: 2
                },
                children: {
                    type: 'integer',
                    title: 'Occupancy.Children',
                    example: 0
                },
                infants: {
                    type: 'integer',
                    title: 'Occupancy.Infants',
                    example: 0
                }
            }
        },
        rooms: {
            type: 'array',
            title: 'Rooms',
            items: {
                type: 'object',
                properties: {
                    room_type_id: {
                        type: 'string',
                        title: 'Room Type ID',
                        example: '994d1375-dbbd-4072-8724-b2ab32ce781b'
                    },
                    rate_plan_id: {
                        type: 'string',
                        title: 'Rate Plan ID',
                        example: 'bab451e7-9ab1-4cc4-aa16-107bf7bbabb2'
                    },
                    checkin_date: {
                        type: 'string',
                        title: 'Check-in Date',
                        example: '2026-12-10'
                    },
                    checkout_date: {
                        type: 'string',
                        title: 'Check-out Date',
                        example: '2026-12-12'
                    },
                    amount: {
                        type: 'string',
                        title: 'Amount',
                        example: '240.00'
                    }
                }
            },
            example: [
                {
                    room_type_id: '994d1375-dbbd-4072-8724-b2ab32ce781b',
                    rate_plan_id: 'bab451e7-9ab1-4cc4-aa16-107bf7bbabb2',
                    checkin_date: '2026-12-10',
                    checkout_date: '2026-12-12',
                    amount: '240.00'
                }
            ]
        }
    }
};

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const {
            arrivalFrom, arrivalTo, departureFrom, departureTo, receivedFrom, receivedTo, outputType
        } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Bookings', value: 'result' });
        }

        // Newest first, one page: Channex calls paging through all bookings an anti-pattern.
        const params = { 'pagination[page]': 1, 'pagination[limit]': 100, 'order[inserted_at]': 'desc' };
        const dates = {
            'filter[arrival_date][gte]': lib.toDate(context, arrivalFrom, 'Arrival From'),
            'filter[arrival_date][lte]': lib.toDate(context, arrivalTo, 'Arrival To'),
            'filter[departure_date][gte]': lib.toDate(context, departureFrom, 'Departure From'),
            'filter[departure_date][lte]': lib.toDate(context, departureTo, 'Departure To'),
            'filter[inserted_at][gte]': receivedFrom || undefined,
            'filter[inserted_at][lte]': receivedTo || undefined
        };
        for (const [key, value] of Object.entries(dates)) {
            if (value) {
                params[key] = value;
            }
        }
        const { data } = await lib.apiRequest(context, { path: '/bookings', params });
        const records = (data.data || []).map(lib.flatten);

        if (records.length === 0) {
            return context.sendJson({}, 'notFound');
        }
        return lib.sendArrayOutput({ context, outputType, records });
    }
};
