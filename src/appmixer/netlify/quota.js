'use strict';

// Netlify allows up to 500 API requests per minute for most requests.
module.exports = {
    rules: [
        {
            limit: 500,
            window: 1000 * 60,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        }
    ]
};
