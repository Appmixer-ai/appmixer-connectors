'use strict';

// Channex rate limits (https://docs.channex.io/api-v.1-documentation/rate-limits):
// standard endpoints 600 requests a minute per API key; each booking and messaging list endpoint
// (GET /bookings, /booking_revisions, /booking_revisions/feed, ...) 100 a minute per API key;
// POST /availability and POST /restrictions 10 a minute per property (answered with 429 and
// Retry-After; the quota manager cannot scope by property, so that one is left to the API).
module.exports = {

    rules: [
        {
            limit: 10,
            window: 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        },
        {
            limit: 100,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'bookings',
            scope: 'userId'
        }
    ]
};
