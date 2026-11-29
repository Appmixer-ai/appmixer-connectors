'use strict';

// Coda (Superhuman Docs) rate limits, per user across all docs (https://coda.io/developers/apis/v1,
// "Rate Limiting"): reading data 100 requests per 6 seconds, writing data (POST/PUT/PATCH) 10 per 6 seconds,
// writing doc content 5 per 10 seconds, listing docs 4 per 6 seconds. Over a limit the API answers 429,
// which lib.request() retries with a back-off.
module.exports = {
    rules: [
        {
            limit: 100,
            window: 6 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'reads',
            scope: 'userId'
        },
        {
            limit: 10,
            window: 6 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'writes',
            scope: 'userId'
        },
        {
            limit: 5,
            window: 10 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'docContent',
            scope: 'userId'
        },
        {
            limit: 4,
            window: 6 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'listDocs',
            scope: 'userId'
        }
    ]
};
