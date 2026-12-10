'use strict';

// The Visma.net Employee API documents no rate limits. The rule keeps one user's flows at a moderate
// pace; lib.js also backs off on 429 and honours Retry-After.
module.exports = {
    rules: [
        {
            limit: 120,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        }
    ]
};
