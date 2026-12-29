'use strict';

// Seam documents no global rate limit, only per-device guardrails (10 access code creations,
// 10 updates and 20 deletions per minute; 15 lock and 15 unlock requests per minute), above which
// it answers 429. https://www.seam.co/docs/api/rate-limits-and-guardrails.md
// A per-user ceiling keeps bursts of a flow (an Each over many rooms) away from those limits.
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
