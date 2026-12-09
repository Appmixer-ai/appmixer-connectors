'use strict';

// Contentful Content Management API rate limit: 7 requests per second per space by default
// (higher on paid plans). Over the limit the API answers 429 with X-Contentful-RateLimit-Reset,
// which lib.request() honours.
// https://www.contentful.com/developers/docs/references/content-management-api/#/introduction/api-rate-limits
module.exports = {
    rules: [
        {
            limit: 7,
            window: 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        }
    ]
};
