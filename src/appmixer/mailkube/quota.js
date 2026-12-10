'use strict';

// https://docs.mailkube.com/api-reference/rate-limits
// Per API key: 600 sends per minute, 60 scheduled-email calls per minute (Make API Call
// shares this bucket), 20 batch operations per minute and 15 per minute for GET /api-keys/me. The plan's send rate (4 per
// second on Free, up to 10) is per organization; lib.request waits out the 429 it causes.
module.exports = {

    rules: [
        {
            limit: 10,
            window: 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'send',
            scope: 'userId'
        },
        {
            limit: 60,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'scheduled',
            scope: 'userId'
        },
        {
            limit: 20,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'batch',
            scope: 'userId'
        },
        {
            limit: 15,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'apiKey',
            scope: 'userId'
        }
    ]
};
