'use strict';

// Microsoft Graph throttles per user and app; Planner has no published numeric limit.
// The same per-user limits the other Microsoft modules use: a 10-minute budget and at
// most 4 requests at a time.
module.exports = {

    rules: [
        {
            limit: 10000,
            window: 1000 * 60 * 10,
            scope: 'userId',
            resource: 'requests'
        },
        {
            limit: 4,
            window: 1000,
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        }
    ]
};
