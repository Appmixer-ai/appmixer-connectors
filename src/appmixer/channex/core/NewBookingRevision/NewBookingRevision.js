'use strict';

const lib = require('../../lib');

const STATUSES = ['new', 'modified', 'cancelled'];
const EVENTS = { new: 'booking_new', modified: 'booking_modification', cancelled: 'booking_cancellation' };
// Longer than the Channex retry window of a webhook delivery (about 24 hours).
const DEDUPE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RECONCILE_INTERVAL_MS = 5 * 60 * 1000;
const LOCK_OPTIONS = { ttl: 60 * 1000, retryDelay: 500, maxRetryCount: 120 };

function selectedStatuses(context) {

    const raw = context.properties.revisionStatus;
    const statuses = raw && raw.length ? lib.normalizeMultiselectInput(raw, context, 'Revision Status') : STATUSES;
    const valid = statuses.filter(status => STATUSES.includes(status));
    return valid.length ? valid : STATUSES;
}

function selectedEvents(context) {

    return selectedStatuses(context).map(status => EVENTS[status]);
}

function isAutomatic(context) {

    return context.properties.acknowledge === 'automatically';
}

/**
 * A booking revision resource as the trigger emits it: its attributes, with the revision ID twice
 * (id and revision_id) so that it reads the same as a booking.
 */
function mapRevision(resource) {

    const revision = lib.flatten(resource);
    revision.revision_id = revision.id;
    return revision;
}

function matches(context, revision) {

    const { propertyId } = context.properties;
    return selectedStatuses(context).includes(revision.status)
        && (!propertyId || revision.property_id === propertyId);
}

function parseTime(value) {

    if (!value) {
        return NaN;
    }
    // Channex times are UTC and may come without a zone designator.
    const text = /[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : value + 'Z';
    return Date.parse(text);
}

async function fetchRevision(context, revisionId) {

    const { data } = await lib.apiRequest(context, { path: '/booking_revisions/' + encodeURIComponent(revisionId) });
    return mapRevision(data.data);
}

/**
 * Loads, changes and saves the state under the trigger's lock, so that a webhook delivery and the
 * reconciliation tick never overwrite each other's changes.
 */
async function withState(context, fn) {

    let lock;
    try {
        lock = await context.lock(context.componentId, LOCK_OPTIONS);
        const state = (await context.loadState()) || {};
        return await fn(state);
    } finally {
        if (lock) {
            await lock.unlock();
        }
    }
}

function prune(emitted) {

    const limit = Date.now() - DEDUPE_TTL_MS;
    for (const id of Object.keys(emitted)) {
        if (!emitted[id] || emitted[id].at < limit) {
            delete emitted[id];
        }
    }
    return emitted;
}

/**
 * Emits a revision at most once, then acknowledges it when Acknowledge is Automatically.
 * Emit first, then ack: an acknowledged revision has its guest contact data masked, and a failed emit
 * must leave the revision in the feed. A failed ack after a successful emit is retried by the next
 * reconciliation without emitting again. Only revisions this trigger emitted are acknowledged.
 * @returns {Promise<boolean>} true when the revision was emitted now
 */
async function emitOnce(context, revision) {

    return withState(context, async state => {
        const emitted = prune({ ...(state.emitted || {}) });
        const entry = emitted[revision.id];
        let sent = false;
        if (!entry) {
            await context.sendJson(revision, 'out');
            emitted[revision.id] = { at: Date.now(), acked: false };
            await context.saveState({ ...state, emitted });
            sent = true;
        }
        if (isAutomatic(context) && !emitted[revision.id].acked) {
            try {
                await lib.apiRequest(context, {
                    method: 'POST',
                    path: '/booking_revisions/' + encodeURIComponent(revision.id) + '/ack'
                });
                emitted[revision.id].acked = true;
                await context.saveState({ ...state, emitted });
            } catch (err) {
                await context.log({ step: 'Acknowledging the revision failed; the next reconciliation retries it.', revisionId: revision.id, error: err.message });
            }
        }
        return sent;
    });
}

/**
 * Reads the feed of unacknowledged revisions (newest first, one page, no property filter: Channex
 * rate-limits per-property feed polling) and emits what a lost webhook delivery did not. Only
 * revisions received after the flow started count, so a backlog the trigger did not produce is never
 * replayed or acknowledged.
 */
async function reconcile(context) {

    const due = await withState(context, async state => {
        if (state.lastReconcileAt && Date.now() - state.lastReconcileAt < RECONCILE_INTERVAL_MS) {
            return null;
        }
        await context.saveState({ ...state, lastReconcileAt: Date.now() });
        return state;
    });
    if (!due) {
        return;
    }
    const startedAt = parseTime(due.startedAt);
    // The dedupe entry of an emitted revision is pruned after DEDUPE_TTL_MS. With Acknowledge set to
    // Manually a revision nobody acknowledges stays in the feed, so without this cut-off it would be
    // emitted again a week later. One hour of margin covers clock skew between Channex and Appmixer.
    const oldest = Date.now() - DEDUPE_TTL_MS + 60 * 60 * 1000;
    const { data } = await lib.apiRequest(context, {
        path: '/booking_revisions/feed',
        params: { 'order[inserted_at]': 'desc', 'pagination[page]': 1, 'pagination[limit]': 100 }
    });
    const revisions = (data.data || []).map(mapRevision)
        .filter(revision => matches(context, revision))
        .filter(revision => !(parseTime(revision.inserted_at) < startedAt))
        .filter(revision => !(parseTime(revision.inserted_at) < oldest))
        .reverse();
    const known = due.emitted || {};
    for (const revision of revisions) {
        const entry = known[revision.id];
        if (entry && (entry.acked || !isAutomatic(context))) {
            continue;
        }
        await emitOnce(context, revision);
    }
}

module.exports = {

    async start(context) {

        const { propertyId } = context.properties;
        const registration = await lib.registerWebhook(context, { events: selectedEvents(context), propertyId });
        return context.saveState({
            ...registration,
            startedAt: new Date().toISOString(),
            lastReconcileAt: Date.now(),
            emitted: {}
        });
    },

    async stop(context) {

        const { webhookId } = (await context.loadState()) || {};
        return lib.unregisterWebhook(context, webhookId);
    },

    async receive(context) {

        if (!context.messages.webhook) {
            return;
        }
        if (!lib.isAuthenticWebhook(context)) {
            await context.log({ step: 'Ignored a webhook call without the secret of this trigger.' });
            return context.response({ error: 'Forbidden' }, 403);
        }
        const delivery = context.messages.webhook.content.data || {};
        const payload = delivery.payload || {};
        const { propertyId } = context.properties;
        if (!selectedEvents(context).includes(delivery.event) || !payload.revision_id
            || (propertyId && (payload.property_id || delivery.property_id) !== propertyId)) {
            return context.response();
        }
        try {
            // Deliveries are a signal: the current revision is read back from the API.
            const revision = await fetchRevision(context, payload.revision_id);
            if (matches(context, revision)) {
                await emitOnce(context, revision);
            }
        } catch (err) {
            // 5xx: Channex retries the delivery, and the reconciliation picks it up as well.
            await context.log({ step: 'Processing the booking webhook failed.', revisionId: payload.revision_id, error: err.message });
            return context.response({ error: 'Processing failed' }, 500);
        }
        return context.response();
    },

    async tick(context) {

        return reconcile(context);
    },

    async test(context) {

        // Read-only: the newest revision of the selected property and statuses, nothing acknowledged.
        const { propertyId } = context.properties;
        const params = { 'order[inserted_at]': 'desc', 'pagination[page]': 1, 'pagination[limit]': 100 };
        if (propertyId) {
            params['filter[property_id]'] = propertyId;
        }
        const { data } = await lib.apiRequest(context, { path: '/booking_revisions', params });
        const revision = (data.data || []).map(mapRevision).find(item => matches(context, item));
        if (!revision) {
            throw new context.CancelError('No booking revision matches the trigger settings yet. Create a booking (for example with Create Booking) to see a real one.');
        }
        return context.sendJson(revision, 'out');
    },

    mapRevision,
    parseTime
};
