'use strict';

// Microsoft Graph throttles Teams per app and tenant (for example 20 requests per second for
// reading and posting chat and channel messages, 30 for joinedTeams, 60 for channels) and per
// chat or channel (about 1 request per second for message writes). A quota can be scoped only by
// user, so each user stays well below the tenant-wide limits; a burst over a per-chat limit is
// retried in commons.js with Retry-After.
// https://learn.microsoft.com/en-us/graph/throttling-limits#microsoft-teams-service-limits
module.exports = {

    rules: [
        {
            limit: 4,               // 4 requests per second
            window: 1000,
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        }
    ]
};
