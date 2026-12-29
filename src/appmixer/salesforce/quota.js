'use strict';

// Salesforce API limits are per org:
// https://developer.salesforce.com/docs/platform/salesforce-app-limits-cheatsheet/guide/salesforce-app-limits-platform-api.html
// The components count these rules per Appmixer user (quota.scope userId in component.json),
// which is close to one connected org.
module.exports = {

    rules: [
        {
            // Total API requests per 24 hours. Salesforce's daily allocation depends on the
            // org edition and its licenses (Enterprise Edition starts at 100,000). 15,000 is the
            // Developer Edition allocation, so this is only a conservative floor that no org
            // goes below, not the real limit of a production org.
            limit: 15000,
            window: 1000 * 60 * 60 * 24, // 24 hours
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests'
        },
        {
            // Salesforce has no rate limit on short requests. It limits only concurrent
            // long-running requests (20 seconds or longer): 25 per production org, 5 per
            // Developer Edition and trial org. That is a concurrency limit, not 25 requests per
            // 20 seconds, so this rule caps how many Salesforce component calls of one user run
            // at once. Short calls release their slot within a second or two, so a burst of
            // inspector source calls (a cold open of a template in the Wizard) queues only briefly.
            limit: 25,
            throttling: 'limit-concurrency',
            queueing: 'fifo',
            resource: 'requests'
        }
    ]
};
