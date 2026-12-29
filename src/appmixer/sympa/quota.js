'use strict';

// Sympa throttles each API interface to 100 requests per hour, shared by GET, POST and PATCH
// ("default throttling level", https://documenter.getpostman.com/view/33639379/2sA3kXG1vX).
// The quota manager cannot count per interface, so it keeps one Appmixer user under 100 requests
// per hour in total, which is never more than Sympa allows, and smooths bursts.
module.exports = {
    rules: [
        {
            limit: 100,
            window: 1000 * 60 * 60,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        },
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
