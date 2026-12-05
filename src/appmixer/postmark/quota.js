'use strict';

// Postmark publishes no fixed rate limit; it answers 429 when requests come too fast.
// https://postmarkapp.com/developer/api/overview#http-response-codes
// A per-user ceiling keeps bursts of a flow (an Each over many recipients) away from it.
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
