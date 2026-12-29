'use strict';

const { randomUUID } = require('crypto');

// Everything related to the Each "delay" feature lives here. When a delay between items is set, the
// list cannot be emitted in a single tight loop (it would block one receive() handler for the whole
// duration and overrun the engine's message processing window). Instead the list is processed in
// batches: each batch fits inside one engine timeout window, and a scheduled timeout drives the next
// batch. The remaining items are parked in the plugin store (see routes.js) because timeout
// deliveries do not carry the original `in` message.
//
// The next batch must start one delay after the last item of the previous one, not minutes later.
// The engine rounds every context.setTimeout up to one minute (WAITING_QUEUE_MIN_TIMEOUT), so a
// timeout set when a batch ends cannot fire one delay later. Each batch therefore sets the timeout of
// the next batch BEFORE it starts sending, for the moment the first item of the next batch is due
// (the batch runs for most of TIMEOUT_INTERVAL, well over that minute). The engine fires timeouts
// close to their due time, and the next batch waits until one delay after the last item sent, so the
// gap between any two items stays the configured delay (plus send latency).
//
// Every batch has a token, kept in component state with the progress, together with the token of the
// timeout that started the batch ('startedBy'). A timeout carrying either one is handled: the current
// batch's own timeout, or a re-delivery of the timeout that started it (the engine re-delivers a
// timeout whose batch threw, e.g. on a sendJson error, and the batch continues from the recorded
// progress). Any other timeout (the orphaned timeout of an attempt that was retried) is ignored.

// Timeout interval in milliseconds (3 minutes). Also the wall-clock budget for a single batch.
const TIMEOUT_INTERVAL = (context) => parseInt(context.config.timeoutIntervalMs, 10) || 180000;
// Safety margin to account for sendJson latency (use 85% of timeout, reserve 15%).
const TIMEOUT_SAFETY_MARGIN = 0.85;
// A batch stops this long before the next batch is due, so that its last item and its progress are
// written before the next batch reads them. Capped at 5% of the window for short test windows.
const HANDOVER_GUARD_MS = 500;

const storeEndpoint = id => `/plugins/appmixer/utils/controls/${encodeURIComponent(id)}`;

/**
 * Calculate upper bound on batch size based on delay and timeout interval.
 * Actual items sent may be fewer due to wall-clock safety margin in sendBatch.
 * @param {Object} context - Appmixer context
 * @param {number} delay - Delay between items in milliseconds
 * @returns {number} - Upper bound on items per batch (used for pre-slicing, not guaranteed count)
 */
function calculateBatchSize(context, delay) {
    // Always return a finite size of at least 1 so the loop makes progress. A batch size below 1
    // (e.g. a custom timeoutIntervalMs config smaller than the delay) or a non-finite one (NaN/
    // Infinity from a bad delay) would otherwise send no items, never advance the index, and
    // re-schedule timeouts forever. Note Math.max(1, NaN) === NaN, so NaN must be handled explicitly.
    const size = Math.floor(TIMEOUT_INTERVAL(context) / delay);
    return Number.isFinite(size) && size >= 1 ? size : 1;
}

/**
 * How many items one batch plans to send: as many as fit into the batch budget (85% of the window),
 * at least one, at most the batch size and the remaining items.
 * @param {Object} context - Appmixer context
 * @param {number} delay
 * @param {number} remaining
 * @returns {number}
 */
function plannedBatchCount(context, delay, remaining) {

    const budget = TIMEOUT_INTERVAL(context) * TIMEOUT_SAFETY_MARGIN;
    const fit = Math.max(1, Math.ceil(budget / delay));
    return Math.min(calculateBatchSize(context, delay), remaining, fit);
}

/**
 * @param {Object} context - Appmixer context
 * @returns {number}
 */
function handoverGuard(context) {

    return Math.min(HANDOVER_GUARD_MS, TIMEOUT_INTERVAL(context) * 0.05);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Send a batch of items with delay between each item.
 * Stops early if the timeout safety deadline is exceeded, or when the next batch is about to start.
 * @param {Object} context - Appmixer context
 * @param {Array} items - Items to send
 * @param {number} startIndex - Starting index in the original list
 * @param {number} count - Total count of items
 * @param {string} correlationId - Correlation ID for this Each execution
 * @param {number} delay - Delay between items in milliseconds
 * @param {number} [nextDueAt] - When the next batch starts (ms timestamp), if one is scheduled
 * @returns {Promise<{ sent: number, lastSentAt: number|null }>}
 */
async function sendBatchTimed(context, items, startIndex, count, correlationId, delay, nextDueAt) {

    const startTime = Date.now();
    const deadline = TIMEOUT_INTERVAL(context) * TIMEOUT_SAFETY_MARGIN;
    const guard = handoverGuard(context);
    let lastSentAt = null;
    let i = 0;

    for (; i < items.length; i++) {
        // The first item always goes out, so every batch makes progress.
        if (i > 0) {
            // Check if we're approaching the timeout deadline
            if (Date.now() - startTime >= deadline) {
                break;
            }
            // The next batch takes over from here.
            if (nextDueAt && Date.now() >= nextDueAt - guard) {
                break;
            }
        }

        const listItem = {
            index: startIndex + i,
            value: items[i],
            count,
            correlationId
        };
        await context.sendJson(listItem, 'item');
        lastSentAt = Date.now();

        // Add delay between items (except for the last item)
        if (delay && i < items.length - 1) {
            await sleep(delay);
        }
    }

    return { sent: i, lastSentAt };
}

/**
 * Send a batch of items with delay between each item. Kept for compatibility, see sendBatchTimed.
 * @returns {Promise<number>} - Number of items actually sent
 */
async function sendBatch(context, items, startIndex, count, correlationId, delay) {

    const { sent } = await sendBatchTimed(context, items, startIndex, count, correlationId, delay);
    return sent;
}

/**
 * Schedule the timeout that starts the next batch, due when its first item is due.
 * @param {Object} context - Appmixer context
 * @param {string} id
 * @param {string} token - The token of the batch that the timeout starts
 * @param {number} dueAt - ms timestamp
 */
async function scheduleNextBatch(context, id, token, dueAt) {

    await context.setTimeout({ id, timestamp: new Date(), token, dueAt }, Math.max(0, dueAt - Date.now()));
}

/**
 * Run one batch from `startIndex`: schedule the next batch first (when this one cannot finish the
 * list), send, and record the progress.
 * @param {Object} context - Appmixer context
 * @param {Object} params
 * @returns {Promise<{ newIndex: number, scheduled: boolean, token: string }>}
 */
async function runBatch(context, {
    id, list, startIndex, count, correlationId, delay, beforeSend, startedBy, prevLastSentAt
}) {

    const token = randomUUID();
    const remaining = list.length - startIndex;
    const planned = plannedBatchCount(context, delay, remaining);
    const batchStart = Date.now();
    const scheduled = planned < remaining;
    const nextDueAt = scheduled ? batchStart + planned * delay : null;

    // This batch is the current one from now on: a timeout of an older attempt is ignored. The token
    // of the timeout that started this batch stays accepted, so that its re-delivery (when this batch
    // throws) resumes the loop instead of being dropped as stale.
    await context.stateSet(id, { index: startIndex, token, startedBy, lastSentAt: prevLastSentAt });
    if (beforeSend) {
        await beforeSend(scheduled);
    }
    if (scheduled) {
        await scheduleNextBatch(context, id, token, nextDueAt);
    }

    const batchItems = list.slice(startIndex, startIndex + planned);
    const { sent, lastSentAt } = await sendBatchTimed(
        context, batchItems, startIndex, count, correlationId, delay, nextDueAt
    );
    const newIndex = startIndex + sent;

    // Persist progress once the batch finishes. This is at-least-once: a crash after some
    // items were sent but before this stateSet will re-deliver the message and re-send the batch.
    await context.stateSet(id, { index: newIndex, token, startedBy, lastSentAt });

    return { newIndex, scheduled, token, lastSentAt };
}

/**
 * Handle a scheduled timeout delivery: continue a delayed Each loop with the next batch.
 * The items live in the plugin store; the current index lives in component state.
 * @param {Object} context - Appmixer context
 */
async function handleTimeout(context) {

    const { id, token, dueAt } = context.messages.timeout.content;

    // The engine may deliver a timeout a little early: start the batch when it is due.
    if (typeof dueAt === 'number' && dueAt > Date.now()) {
        await sleep(dueAt - Date.now());
    }

    const lastSentIndexCache = await context.stateGet(id);
    if (
        token &&
        lastSentIndexCache?.token &&
        lastSentIndexCache.token !== token &&
        lastSentIndexCache.startedBy !== token
    ) {
        // A timeout of an attempt that was retried - the current attempt drives the loop. (A
        // re-delivery of the timeout that started the current batch matches 'startedBy' and resumes.)
        await context.log({ step: 'stale-timeout', message: 'Each timeout: ignoring the timeout of a retried batch.' });
        return;
    }

    // Fetch the stored data from the plugin (items list only)
    const storedData = await context.callAppmixer({
        endPoint: storeEndpoint(id),
        method: 'GET'
    });

    if (!storedData || !storedData.items) {
        // Data no longer exists, nothing to process
        await context.log({ 'step': 'no-data', message: 'Each timeout: nothing to process, stored data missing or has no items' });
        return;
    }

    const { items, delay, correlationId, count } = storedData;

    // Get current index from state (same pattern as non-delayed Each)
    const currentIndex = lastSentIndexCache?.index || 0;

    if (currentIndex >= items.length) {
        // All items have been processed, clean up and send done
        await context.callAppmixer({
            endPoint: storeEndpoint(id),
            method: 'DELETE'
        });
        await context.stateUnset(id);
        await context.sendJson({ count, correlationId, result: [] }, 'done');
        return;
    }

    // One delay after the last item of the previous batch, never sooner.
    const lastSentAt = lastSentIndexCache?.lastSentAt;
    if (typeof lastSentAt === 'number' && lastSentAt + delay > Date.now()) {
        await sleep(lastSentAt + delay - Date.now());
    }

    const result = await runBatch(context, {
        id, list: items, startIndex: currentIndex, count, correlationId, delay,
        startedBy: token, prevLastSentAt: lastSentAt
    });

    if (result.newIndex >= items.length) {
        // All items have been sent, clean up and send done
        await context.callAppmixer({
            endPoint: storeEndpoint(id),
            method: 'DELETE'
        });
        await context.stateUnset(id);
        await context.sendJson({ count, correlationId, result: [] }, 'done');
    } else if (!result.scheduled) {
        // The batch planned to finish the list but ran out of time: continue one delay later.
        await scheduleNextBatch(context, id, result.token, (result.lastSentAt ?? Date.now()) + delay);
    }
}

/**
 * Handle the first (immediate) batch of a delayed Each loop, triggered by the `in` message.
 * Resumable: if the engine re-delivers `in` after an error, state holds our progress and we continue
 * from there instead of restarting from index 0.
 * @param {Object} context - Appmixer context
 * @param {Object} params
 * @param {Array} params.list - The full list to iterate
 * @param {string} params.correlationId - Correlation ID for this Each execution (the retry-stable context.id)
 * @param {number} params.count - Total count of items
 * @param {number} params.delay - Delay between items in milliseconds
 */
async function handleDelayedStart(context, { list, correlationId, count, delay }) {

    const id = context.id;

    // Resume support. If this `receive` runs because the engine re-delivered the `in` message after a
    // previous attempt threw (its built-in retry), state holds our progress. Continue from there
    // instead of restarting from index 0 (which would re-send everything). The correlationId comes
    // from the retry-stable context.id, so it matches across the re-delivery without being persisted.
    const existingState = await context.stateGet(id);
    const startIndex = existingState?.index || 0;

    if (startIndex >= list.length) {
        // Already finished on a prior attempt - just finalize.
        await context.stateUnset(id);
        await context.sendJson({ count, correlationId, result: [] }, 'done');
        return;
    }

    const result = await runBatch(context, {
        id,
        list,
        startIndex,
        count,
        correlationId,
        delay,
        // The next batch reads the list from the plugin store, so it is stored before the next batch
        // is scheduled. If this POST throws (e.g. dropped keep-alive -> EPROTO), the engine
        // re-delivers `in` and nothing has been sent yet.
        beforeSend: scheduled => scheduled && storeItems(context, id, { list, delay, correlationId, count })
    });

    if (result.newIndex >= list.length) {
        // All items sent. Clean up the store if this batch had to use it.
        if (result.scheduled) {
            await context.callAppmixer({ endPoint: storeEndpoint(id), method: 'DELETE' });
        }
        await context.stateUnset(id);
        await context.sendJson({ count, correlationId, result: [] }, 'done');
    } else if (!result.scheduled) {
        // The batch planned to finish the list but ran out of time: the remaining items go through
        // the store and a timeout one delay later.
        await storeItems(context, id, { list, delay, correlationId, count });
        await scheduleNextBatch(context, id, result.token, (result.lastSentAt ?? Date.now()) + delay);
    }
}

/**
 * Park the list in the plugin store for the timeout-driven batches.
 * @param {Object} context - Appmixer context
 * @param {string} id
 * @param {Object} data
 */
async function storeItems(context, id, { list, delay, correlationId, count }) {

    await context.callAppmixer({
        endPoint: storeEndpoint(id),
        method: 'POST',
        body: {
            items: list,
            delay,
            correlationId,
            count
        }
    });
}

module.exports = {
    TIMEOUT_INTERVAL,
    TIMEOUT_SAFETY_MARGIN,
    HANDOVER_GUARD_MS,
    calculateBatchSize,
    plannedBatchCount,
    sendBatch,
    handleTimeout,
    handleDelayedStart
};
