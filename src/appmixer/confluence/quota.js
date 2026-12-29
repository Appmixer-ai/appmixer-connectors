'use strict';

// Atlassian rate-limits Confluence Cloud REST calls and answers HTTP 429 with a
// Retry-After header (lib.request() honours it). This rule keeps one user's flows
// well below that.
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
