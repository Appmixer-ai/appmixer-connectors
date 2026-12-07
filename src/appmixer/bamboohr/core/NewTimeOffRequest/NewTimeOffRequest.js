'use strict';

const lib = require('../../lib');

// BambooHR has no time off webhooks. Polls GET /api/v1/time_off/requests?updatedSince= and fires
// for requests not seen before that were created on or after the trigger's start day. Requests
// already there at start are recorded as seen on the first run.

const OVERLAP_MS = 2 * 60 * 1000;
const MAX_SEEN = 5000;

const statusFilter = (context) => {

    const statuses = context.properties.statuses;
    return statuses ? lib.normalizeMultiselectInput(statuses, context, 'Statuses') : [];
};

module.exports = {

    async tick(context) {

        const state = await context.loadState() || {};
        const now = new Date();

        if (!state.since) {
            // Baseline: the requests changed in the last day are not new.
            const baseline = await lib.listTimeOffRequests(context, {
                updatedSince: lib.toIsoSeconds(now.getTime() - 24 * 60 * 60 * 1000)
            });
            return context.saveState({
                since: now.toISOString(),
                startDate: now.toISOString().slice(0, 10),
                seen: baseline.map(item => String(item.id)).slice(-MAX_SEEN)
            });
        }

        // A small overlap covers clock differences; "seen" removes the repeats.
        const requests = await lib.listTimeOffRequests(context, {
            updatedSince: lib.toIsoSeconds(new Date(state.since).getTime() - OVERLAP_MS)
        });
        const seen = new Set(state.seen || []);
        const statuses = statusFilter(context);

        for (const item of requests) {
            const id = String(item.id);
            if (seen.has(id)) {
                continue;
            }
            seen.add(id);
            if (item.created && item.created < state.startDate) {
                continue;
            }
            if (statuses.length && !statuses.includes(item.status && item.status.status)) {
                continue;
            }
            await context.sendJson(lib.mapTimeOffRequest(item), 'out');
        }

        return context.saveState({
            since: now.toISOString(),
            startDate: state.startDate,
            seen: Array.from(seen).slice(-MAX_SEEN)
        });
    },

    // Flow Test Mode: the newest request created in the last 30 days, read-only.
    async test(context) {

        const statuses = statusFilter(context);
        const requests = await lib.listTimeOffRequests(context, {
            updatedSince: lib.toIsoSeconds(Date.now() - 30 * 24 * 60 * 60 * 1000)
        });
        const newest = requests
            .filter(item => !statuses.length || statuses.includes(item.status && item.status.status))
            .sort((a, b) => Number(b.id) - Number(a.id))[0];
        if (!newest) {
            throw new Error('No matching time off request changed in the last 30 days to use as an example.');
        }
        return context.sendJson(lib.mapTimeOffRequest(newest), 'out');
    }
};
