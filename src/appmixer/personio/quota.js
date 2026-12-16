'use strict';

// Personio publishes per-endpoint limits for the v1 API (2000 requests/min per IP, GET employees
// 300/min, documents 60/min) and none for most of v2, where 429s are reported. The rules keep one
// user's flows at a moderate pace; the documents rule matches the v1 upload limit.
module.exports = {
    rules: [
        {
            limit: 120,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        },
        {
            limit: 60,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'documents',
            scope: 'userId'
        }
    ]
};
