'use strict';

// Clockify rate limits (https://docs.clockify.me/, "Rate limiting"), counted per workspace for the
// X-Api-Key header: FREE 30 requests an hour, TRIAL/BASIC/STANDARD/PRO 20 a second, ENTERPRISE 50 a
// second. The plan is not known here, so the quota keeps under the paid limit; a FREE workspace gets
// 429 answers from the API once its hourly budget is spent.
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
