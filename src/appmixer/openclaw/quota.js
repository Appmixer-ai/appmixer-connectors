'use strict';

// The plugin documents no rate limit of its own. Every call here starts work on the gateway
// owner's agents, so this caps how fast one user hands runs over. Run Agent and Run Task return
// once the job starts, so the window bounds how fast jobs start, not how many run at once.
module.exports = {
    rules: [
        {
            limit: 30,
            window: 1000 * 60,
            throttling: 'window-sliding',
            queueing: 'fifo',
            resource: 'requests',
            scope: 'userId'
        }
    ]
};
