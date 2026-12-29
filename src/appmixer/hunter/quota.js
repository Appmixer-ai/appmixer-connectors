'use strict';

// Hunter rate limits (https://hunter.io/api-documentation): 50 requests per second for the whole
// API; Domain Search, Email Finder and the enrichment endpoints 15 per second and 500 per minute;
// Email Verifier 10 per second and 300 per minute. A rate limit answers 403, not 429.
module.exports = {
    rules: [
        {
            limit: 15,
            window: 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        },
        {
            limit: 500,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'searches',
            scope: 'userId'
        },
        {
            limit: 10,
            window: 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'verifications',
            scope: 'userId'
        },
        {
            limit: 300,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'verifications',
            scope: 'userId'
        }
    ]
};
