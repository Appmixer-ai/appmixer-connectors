'use strict';

// CatalystOne applies rate limits and bandwidth quotas per client and per tenant but does not
// publish the numbers (https://developer.catalystone.com/request-throttling). This conservative
// limit keeps a flow from bursting; lib.request() handles 429 and quota 403 with Retry-After.
module.exports = {
    rules: [
        {
            limit: 5,
            window: 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        }
    ]
};
