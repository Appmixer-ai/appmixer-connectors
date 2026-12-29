'use strict';

const lib = require('../../lib');

// Polls GET /api/v1/employees/changed. BambooHR returns each employee once with the latest change
// at or after "since", and "latest" - the time of the newest change, which becomes the next since.
// A change at exactly that time comes back on the next poll; seenAtLatest keeps it from firing twice.

const changeKey = change => `${change.employeeId}:${change.action}:${change.lastChanged}`;

module.exports = {

    async tick(context) {

        const changeType = context.properties.changeType || 'all';
        const state = await context.loadState() || {};

        if (!state.since) {
            // First run: start from now; earlier changes do not fire.
            return context.saveState({ since: new Date().toISOString(), seenAtLatest: [] });
        }

        const { latest, changes } = await lib.getChangedEmployees(context, state.since, changeType);
        const seen = new Set(state.seenAtLatest || []);
        const fresh = changes.filter(change => !seen.has(changeKey(change))).reverse();

        for (const change of fresh) {
            await context.sendJson(change, 'out');
        }

        const nextSince = latest && !isNaN(new Date(latest).getTime()) ? new Date(latest).toISOString() : state.since;
        const atLatest = changes.filter(change => change.lastChanged
            && new Date(change.lastChanged).getTime() === new Date(nextSince).getTime()).map(changeKey);
        return context.saveState({
            since: nextSince,
            seenAtLatest: nextSince === state.since ? Array.from(new Set([...seen, ...atLatest])) : atLatest
        });
    },

    // Flow Test Mode: the newest change of the last 30 days, read-only.
    async test(context) {

        const changeType = context.properties.changeType || 'all';
        const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const { changes } = await lib.getChangedEmployees(context, since, changeType);
        if (!changes[0]) {
            throw new Error('No employee change in the last 30 days to use as an example.');
        }
        return context.sendJson(changes[0], 'out');
    }
};
