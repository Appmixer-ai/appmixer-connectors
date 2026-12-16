'use strict';

// BambooHR does not publish its rate limits (https://documentation.bamboohr.com/docs/api-details):
// requests "deemed too frequent" get 429 with a Retry-After header. The rule keeps one user's flows
// at a moderate pace; the components also retry a 429 after its Retry-After.
module.exports = {
    rules: [
        {
            limit: 100,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        }
    ]
};
