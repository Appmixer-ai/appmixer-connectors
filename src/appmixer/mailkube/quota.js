'use strict';

// https://docs.mailkube.com/api-reference/rate-limits
// Per API key: 60 scheduled-email calls per minute (Make API Call shares this bucket)
// and 15 per minute for GET /api-keys/me.
module.exports = {

    rules: [
        {
            limit: 60,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'scheduled',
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
