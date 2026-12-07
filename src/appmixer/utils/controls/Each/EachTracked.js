'use strict';

const { randomUUID } = require('crypto');
const eachDelay = require('./EachDelay');

// Engine-tracked loops. The engine sets context.loop on the Each (role 'start') and the Continue Each
// (role 'end') of a loop whose Continue Each carries the designer-set 'loop: { eachId }' field in its
// descriptor (Appmixer-ai/appmixer-core#4403). It is never set in flow test runs or static calls, and
// never for a loop without that field: such loops run exactly as before (Each.js, EachDelay.js,
// EachSequential.js).
//
// The engine tracks the work of every item; this component only emits the items:
//   - context.loop.start({ count, sequential }) opens the loop for the 'in' message, idempotently: a
//     re-delivery of the same 'in' returns the same loopId with resumed: true.
//   - context.loop.sendItem(loopId, index, item) emits the item on the 'item' port with the engine's
//     item anchor. It returns false without emitting when the item was emitted already or the loop is
//     over, so re-sending is always safe. What it throws is not caught: the message is retried.
//   - Sequential: item 0 goes out on 'in', item n + 1 when the engine reports item n finished on the
//     input port 'loop' ({ event: 'itemFinished', loopId, index, status }), after the delay if set.
//   - Parallel: every item goes out on 'in', paced by the delay if set.
// The after-the-loop output is the Continue Each's, on the engine's loop-complete signal. Each does
// not emit 'done' in this mode, and 'Item Timeout' does not apply: the engine decides when an item
// has finished.
//
// The signals do not carry the list, so a loop that sends items later (sequential, or parallel with a
// delay) keeps it in flow state (one document per key, see EachSequential.js for why not component
// state). It is saved before the first item goes out and removed once the last one was sent.
//
// The delay is waited in-process, not with context.setTimeout: the engine rounds every timeout up to
// one minute (WAITING_QUEUE_MIN_TIMEOUT), which would turn a 1 s delay into a minute. A parallel loop
// with a delay is sent in batches like an unbound delayed loop (EachDelay.js): each batch schedules
// the next one, due when its first item is due, before it starts sending.

const loopKey = loopId => `each-loop:${loopId}`;
const progressKey = loopId => `each-loop-progress:${loopId}`;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Whether this Each runs an engine-tracked loop.
 * @param {Object} context - Appmixer context
 * @returns {boolean}
 */
function isTracked(context) {

    return !!context.loop && context.loop.role === 'start';
}

/**
 * The content of the 'item' port - the same shape as in an unbound loop.
 */
function itemContent(loop, index) {

    return { index, value: loop.items[index], count: loop.count, correlationId: loop.correlationId };
}

/**
 * Remove what the loop keeps once its last item was sent.
 * @param {Object} context - Appmixer context
 * @param {string} loopId
 */
async function forget(context, loopId) {

    await context.flow.stateUnset(progressKey(loopId));
    await context.flow.stateUnset(loopKey(loopId));
}

/**
 * Send items of a parallel loop with a delay, from 'startIndex', as one batch. The next batch is
 * scheduled before the first item goes out (see EachDelay.js).
 * @param {Object} context - Appmixer context
 * @param {string} loopId
 * @param {Object} loop - The stored loop
 * @param {number} startIndex
 * @param {Object} [origin]
 * @param {string} [origin.startedBy] - The token of the timeout that started this batch
 * @param {number} [origin.prevLastSentAt] - When the previous batch sent its last item
 */
async function sendDelayedBatch(context, loopId, loop, startIndex, { startedBy, prevLastSentAt } = {}) {

    const { count, delay } = loop;
    const remaining = count - startIndex;
    const planned = eachDelay.plannedBatchCount(context, delay, remaining);
    const token = randomUUID();
    const batchStart = Date.now();
    const nextIndex = startIndex + planned;
    const nextDueAt = nextIndex < count ? batchStart + planned * delay : null;
    const deadline = batchStart + eachDelay.TIMEOUT_INTERVAL(context) * eachDelay.TIMEOUT_SAFETY_MARGIN;
    const guard = Math.min(eachDelay.HANDOVER_GUARD_MS, eachDelay.TIMEOUT_INTERVAL(context) * 0.05);

    // The token of the timeout that started this batch stays accepted (see handleTimeout): if this
    // batch throws, the engine re-delivers that timeout and it must resume the loop, not be dropped.
    await context.flow.stateSet(progressKey(loopId), {
        next: startIndex, token, startedBy, lastSentAt: prevLastSentAt
    });
    if (nextDueAt) {
        await context.setTimeout(
            { tracked: true, loopId, next: nextIndex, token, dueAt: nextDueAt },
            Math.max(0, nextDueAt - Date.now())
        );
    }

    let index = startIndex;
    let lastSentAt = null;
    for (; index < nextIndex; index++) {
        if (lastSentAt !== null) {
            if (Date.now() >= deadline || (nextDueAt && Date.now() >= nextDueAt - guard)) {
                break;
            }
        }
        if (await context.loop.sendItem(loopId, index, itemContent(loop, index))) {
            lastSentAt = Date.now();
            if (index < count - 1) {
                await sleep(delay);
            }
        }
    }

    if (index >= count) {
        return forget(context, loopId);
    }
    await context.flow.stateSet(progressKey(loopId), { next: index, token, startedBy, lastSentAt });
    if (!nextDueAt) {
        // The batch planned to finish the list but fell behind: a batch follows one delay later. (A
        // scheduled batch reads the progress, so it also picks up what this one did not send.)
        await context.setTimeout(
            { tracked: true, loopId, next: index, token, dueAt: (lastSentAt ?? Date.now()) + delay },
            delay
        );
    }
}

/**
 * Handle the 'in' message of an engine-tracked loop.
 * @param {Object} context - Appmixer context
 * @param {Object} params
 * @param {Array} params.list
 * @param {number} params.delay
 * @param {boolean} params.sequential
 * @param {string} params.correlationId
 */
async function handleStart(context, { list, delay, sequential, correlationId }) {

    const count = list.length;
    const { loopId } = await context.loop.start({ count, sequential });

    if (count === 0) {
        // The engine completes the loop at once: the Continue Each emits result: [].
        return;
    }

    const loop = { items: list, count, delay, sequential, correlationId };

    if (!sequential && !delay) {
        // Every item from this message: nothing to keep. On a resumed start the items already
        // emitted are skipped by sendItem.
        for (let index = 0; index < count; index++) {
            await context.loop.sendItem(loopId, index, itemContent(loop, index));
        }
        return;
    }

    if (count > 1) {
        // Before the first item: whichever node gets the next signal or timeout reads it back.
        await context.flow.stateSet(loopKey(loopId), loop);
    }

    if (sequential) {
        // The next items go out on the engine's itemFinished signals (handleSignal).
        return context.loop.sendItem(loopId, 0, itemContent(loop, 0));
    }

    // Parallel with a delay. A resumed start continues from the recorded progress.
    const progress = await context.flow.stateGet(progressKey(loopId));
    return sendDelayedBatch(context, loopId, loop, progress?.next || 0);
}

/**
 * Handle a loop signal delivered by the engine on the input port 'loop'.
 * @param {Object} context - Appmixer context
 */
async function handleSignal(context) {

    const { event, loopId, index } = context.messages.loop.content || {};
    if (event !== 'itemFinished' || !loopId || !Number.isInteger(index)) {
        // 'complete' is for the Continue Each; anything else is not for us.
        return;
    }

    const loop = await context.flow.stateGet(loopKey(loopId));
    if (!loop || !loop.sequential) {
        // A parallel loop, or a loop whose last item was sent already: nothing to emit.
        return;
    }

    const next = index + 1;
    if (next >= loop.count) {
        return forget(context, loopId);
    }

    if (loop.delay) {
        await sleep(loop.delay);
    }

    // Returns false for a repeated signal (the item was emitted already) - nothing runs twice.
    await context.loop.sendItem(loopId, next, itemContent(loop, next));

    if (next === loop.count - 1) {
        // The last item is out: nothing else will read the list.
        return forget(context, loopId);
    }
}

/**
 * Handle the timeout that starts the next batch of a parallel loop with a delay.
 * @param {Object} context - Appmixer context
 */
async function handleTimeout(context) {

    const { loopId, next, token, dueAt } = context.messages.timeout.content;

    if (typeof dueAt === 'number' && dueAt > Date.now()) {
        await sleep(dueAt - Date.now());
    }

    const loop = await context.flow.stateGet(loopKey(loopId));
    if (!loop) {
        // Every item was sent.
        return;
    }
    const progress = await context.flow.stateGet(progressKey(loopId));
    if (progress?.token && token && progress.token !== token && progress.startedBy !== token) {
        // The timeout of a batch that was retried: the current batch drives the loop. A re-delivery of
        // the timeout that started the current batch (that batch threw) matches 'startedBy' and
        // resumes from the recorded progress; sendItem skips what was emitted already.
        return;
    }

    const startIndex = Number.isInteger(progress?.next) ? progress.next : next;
    if (typeof progress?.lastSentAt === 'number' && progress.lastSentAt + loop.delay > Date.now()) {
        await sleep(progress.lastSentAt + loop.delay - Date.now());
    }
    return sendDelayedBatch(context, loopId, loop, startIndex, {
        startedBy: token,
        prevLastSentAt: progress?.lastSentAt
    });
}

module.exports = {
    isTracked,
    loopKey,
    progressKey,
    handleStart,
    handleSignal,
    handleTimeout
};
