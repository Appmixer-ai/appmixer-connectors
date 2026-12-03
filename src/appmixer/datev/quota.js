'use strict';

// DATEV publishes no request limits. It limits behaviour instead: no blanket 24/7 calls without a
// concrete customer interest, and an error rate under 10 %
// (https://developer.datev.de/en/guides/interface-requirements). Throttle every user to a steady
// rate and queue the overflow, so a burst from a flow does not hit DATEV all at once.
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
