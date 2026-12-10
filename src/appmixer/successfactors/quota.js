'use strict';

// SAP SuccessFactors rate limits (Rate Limits, KBA 3792944):
// https://help.sap.com/docs/SAP_SUCCESSFACTORS_PLATFORM/d599f15995d348a1b45ba5603e2aba9b/335e2bb91fd34f5ba3ff5bfcf00ba4aa.html
// 600 requests per minute for the whole tenant - all integrations and users together - plus
// per-resource limits: upsert 25/min, Candidate 50/min, JobApplication 75/min, $metadata 25/min.
// Appmixer can only count per Appmixer user, so these rules stay well below SAP's numbers to leave
// room for the tenant's other integrations. lib.request() honours Retry-After on a 429.
module.exports = {
    rules: [
        {
            limit: 300,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        },
        {
            limit: 20,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'upsert',
            scope: 'userId'
        },
        {
            limit: 40,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'candidates',
            scope: 'userId'
        },
        {
            limit: 60,
            window: 60 * 1000,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'jobApplications',
            scope: 'userId'
        }
    ]
};
