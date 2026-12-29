'use strict';

// Okta rate limits are per endpoint and per org, and depend on the org's plan
// (https://developer.okta.com/docs/reference/rate-limits/). Over a limit the API answers 429 with
// X-Rate-Limit-Reset, which lib.request() honours. This rule keeps one Appmixer user well below
// the lowest per-minute limits of the endpoints the connector calls.
module.exports = {
    rules: [
        {
            limit: 100,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        }
    ]
};
