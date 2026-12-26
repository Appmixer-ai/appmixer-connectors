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
// call cannot outlive the lock either; pollEvents retries a transient failure itself and re-arms
// the lock before every attempt.
const HTTP_TIMEOUT = 30 * 1000;
const REQUEST_OPTIONS = { timeout: HTTP_TIMEOUT, retry: false };

// Attempts per page for a transient failure (a dropped connection such as "Premature close",
// a socket reset or timeout, HTTP 429 or 5xx). Anything else fails the tick right away.
const MAX_ATTEMPTS = 3;
const RETRY_DELAY = 1000;

function httpStatus(err) {

    const status = err.response?.status ?? err.status ?? err.code;
    return /^\d{3}$/.test(String(status)) ? Number(status) : undefined;
}

function isTransient(err) {

    const status = httpStatus(err);
    if (status) {
        return status === 429 || status >= 500;
    }
    // No HTTP status: the request never got a complete response (network error).
    return true;
}

async function getPageWithRetry(getPage, options, lock) {

    for (let attempt = 1; ; attempt++) {
        await lock.extend(LOCK_TTL);
        try {
            return await getPage(options);
        } catch (err) {
            if (attempt >= MAX_ATTEMPTS || !isTransient(err)) {
                throw err;
            }
            await new Promise(resolve => setTimeout(resolve, RETRY_DELAY * attempt));
        }
    }
}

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

            let page;
            try {
                page = await getPageWithRetry(
                    getPage,
                    { updatedMin: since, nextPageToken: pageToken, requestOptions: REQUEST_OPTIONS },
                    lock
                );
            } catch (err) {
                const status = httpStatus(err);
                if (pageToken && (status === 400 || status === 410)) {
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

module.exports = { pollEvents, MAX_PAGES_PER_TICK, LOCK_TTL, HTTP_TIMEOUT, MAX_ATTEMPTS, RETRY_DELAY };
