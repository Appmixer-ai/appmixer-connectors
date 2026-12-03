'use strict';

// Worldline Direct does not document a rate limit; the API only declares 429
// "Request rate threshold exceeded" on some operations. Throttle every component to a
// conservative shared budget and queue the overflow.
module.exports = {

    rules: [
        {
            limit: 10,
            window: 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        }
    ]
};
