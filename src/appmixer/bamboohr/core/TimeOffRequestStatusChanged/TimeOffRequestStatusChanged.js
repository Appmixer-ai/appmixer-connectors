'use strict';

const lib = require('../../lib');

// BambooHR has no time off webhooks. Polls GET /api/v1/time_off/requests?updatedSince= and keeps
// the last known status of each request; a different status fires. A request first seen after
// the start fires only when its status changed on or after the trigger's start day and is not
// "requested" (a new request is not a status change).

const OVERLAP_MS = 2 * 60 * 1000;
const MAX_KNOWN = 5000;

const statusOf = item => (item && item.status && item.status.status) || '';

const statusFilter = (context) => {

    const statuses = context.properties.statuses;
    return statuses ? lib.normalizeMultiselectInput(statuses, context, 'Statuses') : [];
};

// Request IDs are integer-like keys, which JavaScript orders numerically: this keeps the highest IDs,
// the newest requests. A dropped older request still fires when its status changes later (first-seen
// rule in tick), only without previousStatus.
const trim = (known) => {

    const entries = Object.entries(known);
    return entries.length > MAX_KNOWN ? Object.fromEntries(entries.slice(-MAX_KNOWN)) : known;
};

module.exports = {

    async tick(context) {

        const state = await context.loadState() || {};
        const now = new Date();

        if (!state.since) {
            // Baseline: the current status of the requests changed in the last day.
            const baseline = await lib.listTimeOffRequests(context, {
                updatedSince: lib.toIsoSeconds(now.getTime() - 24 * 60 * 60 * 1000)
            });
            const known = {};
            baseline.forEach(item => { known[String(item.id)] = statusOf(item); });
            return context.saveState({
                since: now.toISOString(),
                startDate: now.toISOString().slice(0, 10),
                known: trim(known)
            });
        }

        const requests = await lib.listTimeOffRequests(context, {
            updatedSince: lib.toIsoSeconds(new Date(state.since).getTime() - OVERLAP_MS)
        });
        const known = { ...(state.known || {}) };
        const statuses = statusFilter(context);

        for (const item of requests) {
            const id = String(item.id);
            const status = statusOf(item);
            const previous = known[id];
            known[id] = status;

            let changed;
            if (previous !== undefined) {
                changed = previous !== status;
            } else {
                const lastChanged = item.status && item.status.lastChanged;
                changed = status !== 'requested' && !!lastChanged && lastChanged >= state.startDate;
            }
            if (!changed || (statuses.length && !statuses.includes(status))) {
                continue;
            }
            const output = lib.mapTimeOffRequest(item);
            if (previous) {
                output.previousStatus = previous;
            }
            await context.sendJson(output, 'out');
        }

        return context.saveState({ since: now.toISOString(), startDate: state.startDate, known: trim(known) });
    },

    // Flow Test Mode: the request whose status changed last in the last 30 days, read-only.
    async test(context) {

        const statuses = statusFilter(context);
        const requests = await lib.listTimeOffRequests(context, {
            updatedSince: lib.toIsoSeconds(Date.now() - 30 * 24 * 60 * 60 * 1000)
        });
        const newest = requests
            .filter(item => statusOf(item) !== 'requested')
            .filter(item => !statuses.length || statuses.includes(statusOf(item)))
            .sort((a, b) => String((b.status && b.status.lastChanged) || '').localeCompare(String((a.status && a.status.lastChanged) || '')))[0];
        if (!newest) {
            throw new Error('No matching time off request changed in the last 30 days to use as an example.');
        }
        return context.sendJson(lib.mapTimeOffRequest(newest), 'out');
    }
};
