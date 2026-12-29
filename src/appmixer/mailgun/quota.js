'use strict';

// Mailgun publishes no fixed request rate for the API; it answers 429 (and 420 on the /messages
// recipient limit) when an account goes over its limits. Keep each user well below that.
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
