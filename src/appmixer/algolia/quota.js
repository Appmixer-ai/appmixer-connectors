'use strict';

// Algolia limits indexing per application (https://support.algolia.com/hc/articles/4406975251089)
// and answers 429 when a client goes over it; the Build (free) plan also caps search requests a
// month. The rule below keeps one user's flows to 10 requests a second.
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
