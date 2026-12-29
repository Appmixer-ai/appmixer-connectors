'use strict';

// lemlist rate limit (https://developer.lemlist.com/api-reference/getting-started/rate-limits.md):
// 20 requests per 2 seconds on all routes, per API key. Over it lemlist answers 429 with Retry-After.
module.exports = {

    rules: [
        {
            limit: 20,
            window: 2000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        }
    ]
};
