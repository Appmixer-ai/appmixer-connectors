'use strict';

// Shared polling loop of the event triggers (NewEvent, UpdatedEvent, DeletedEvent).
//
// Each tick walks `events.list` (orderBy: updated, updatedMin: since) page by page. Without the
// guards below (issue #2838) one tick walked every page of a busy calendar, nothing stopped the
// next tick from starting while it was still paging (both emitted the same events), and `since`
// was saved only at the very end, so a tick that never finished made every later tick replay the
// same backlog.

// Pages read by one tick. The rest of a backlog is continued on the next tick from the stored
// page token.
const MAX_PAGES_PER_TICK = 10;

// TTL of the component lock. Re-armed before every page and after the events of a page are
// emitted, so it has to cover one API call (HTTP_TIMEOUT) or the emits of one page.
const LOCK_TTL = 60 * 1000;

// Hard timeout of one events.list call. Retries of the Google client are switched off so that a
// call cannot outlive the lock either; a failed page is simply read again on the next tick.
const HTTP_TIMEOUT = 30 * 1000;
const REQUEST_OPTIONS = { timeout: HTTP_TIMEOUT, retry: false };

/**
 * Run one tick of an event trigger.
 * @param {Context} context
 * @param {Object} options
 * @param {function(Object): Promise<{ items: Object[], nextPageToken?: string }>} options.getPage
 *   Reads one page: called with { updatedMin, nextPageToken, requestOptions }.
 * @param {function(Object, string): boolean} options.filter Whether an event fires, given the baseline.
 * @param {function(Object): Promise} options.emit Sends one event.
 */
async function pollEvents(context, { getPage, filter, emit }) {

    let lock;
    try {
        // maxRetryCount: 0 - the previous tick still runs, skip this one.
        lock = await context.lock(context.componentId, { ttl: LOCK_TTL, maxRetryCount: 0 });
    } catch (err) {
        return;
    }

    try {
        const now = new Date().toISOString();
        const state = await context.loadState();
        // `since` is the baseline of the walk in progress and stays fixed until its last page has
        // been read; `walkStartedAt` becomes the next baseline. `pageToken` is set while a walk
        // continues over several ticks.
        const since = state.since || now;
        const walkStartedAt = state.pageToken ? (state.walkStartedAt || now) : now;
        let pageToken = state.pageToken;

        for (let pages = 0; pages < MAX_PAGES_PER_TICK; pages++) {

            await lock.extend(LOCK_TTL);
            let page;
            try {
                page = await getPage({ updatedMin: since, nextPageToken: pageToken, requestOptions: REQUEST_OPTIONS });
            } catch (err) {
                const status = err.status || err.code || err.response?.status;
                if (pageToken && (status === 400 || status === 410 || status === '400' || status === '410')) {
                    // The stored page token is no longer accepted: start the walk over from the
                    // same baseline on the next tick instead of failing on it forever.
                    await context.saveState({ since });
                }
                throw err;
            }

            for (const item of page.items.filter(item => filter(item, since))) {
                await emit(item);
            }

            pageToken = page.nextPageToken;
            if (!pageToken) {
                // Walk finished: everything modified before it started has been read.
                await context.saveState({ since: walkStartedAt });
                return;
            }
            // Progress is saved after every page, a tick that does not finish resumes here.
            await context.saveState({ since, pageToken, walkStartedAt });
            await lock.extend(LOCK_TTL);
        }
    } finally {
        try {
            await lock.unlock();
        } catch (err) {
            // The lock expires on its own.
        }
    }
}

module.exports = { pollEvents, MAX_PAGES_PER_TICK, LOCK_TTL, HTTP_TIMEOUT };
