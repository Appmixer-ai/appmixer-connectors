'use strict';

// https://developers.google.com/webmaster-tools/limits
module.exports = {

    rules: [
        // Sites, Sitemaps and other resources: 20 QPS per user.
        {
            limit: 20,
            window: 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        },
        // Search Analytics: 1,200 QPM per site and per user.
        {
            limit: 1200,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'searchAnalytics',
            scope: 'userId'
        },
        // URL Inspection: 600 QPM per site (2,000 QPD per site is enforced by Google).
        {
            limit: 600,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'urlInspection',
            scope: 'userId'
        }
    ]
};
