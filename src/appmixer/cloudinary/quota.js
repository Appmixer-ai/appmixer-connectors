'use strict';

// The Admin API is rate limited per hour (500 requests on the free plan, 2000 and more on paid plans,
// answered with HTTP 420); the Upload API is not rate limited
// (https://cloudinary.com/documentation/admin_api_overview, "Usage limits"). The hourly limit depends
// on the plan, so it is left to the API; this rule only spreads bursts of one user.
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
