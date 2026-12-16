'use strict';

const lib = require('../../lib');

/**
 * The state the polling starts from: every employee that exists (known: an employee missing from it is
 * new) and the last change of those changed since yesterday (seen: what the first tick must not report).
 */
const baseline = async (context, includeDrafts, day) => {

    const { employees, truncated } = await lib.employeeBaseline(context, { includeDrafts });
    if (truncated) {
        await context.log({ step: 'More employees than the baseline reads: some updates may be reported as new.' });
    }
    const from = lib.addDays(day, -1);
    const seen = {};
    for (const employee of employees) {
        if (employee.id && String(employee.lastChange || '').slice(0, 10) >= from) {
            seen[employee.id] = employee.lastChange;
        }
    }
    return { known: employees.map(item => item.id).filter(Boolean), seen, day };
};

/**
 * One poll. GET /employees?fromLastChangedDate= is date-granular and strictly greater-than, so every tick
 * reads the changes since the day before its last successful tick (all pages; the API has no sort) and
 * reports an employee whose lastChange differs from the one it saw: the ID plus lastChange dedupe. The
 * Employee API returns no deleted employees, so deletions are not reported here (Employee Changed,
 * the webhook trigger, reports them).
 * @returns {Promise<{outputs: object[], state: object}|null>} null: keep the state (partial answer)
 */
const poll = async (context, state, { events, includeDrafts }, day = lib.today()) => {

    const from = lib.addDays(state.day || day, -1);
    const { employees, truncated } = await lib.getAllEmployees(context, {
        fromLastChangedDate: from,
        includeDrafts: includeDrafts ? true : undefined
    });
    const seen = state.seen || {};
    // A partial answer, or an empty one while the state knows changes, must not become the state.
    if (truncated || (!employees.length && Object.keys(seen).length)) {
        return null;
    }
    const known = new Set(Array.isArray(state.known) ? state.known : []);
    const outputs = [];
    const changed = employees
        .filter(employee => employee && employee.id && employee.lastChange !== seen[employee.id])
        .sort((a, b) => String(a.lastChange || '').localeCompare(String(b.lastChange || '')));
    for (const employee of changed) {
        const changeType = known.has(employee.id) ? 'updated' : 'created';
        known.add(employee.id);
        if (lib.wantsChange(events, changeType)) {
            outputs.push({ ...lib.toEmployeeRecord(employee, day), changeType, actionDate: employee.lastChange });
        }
    }
    const nextSeen = {};
    for (const employee of employees) {
        if (employee && employee.id) {
            nextSeen[employee.id] = employee.lastChange;
        }
    }
    return { outputs, state: { known: [...known], seen: nextSeen, day } };
};

module.exports = {

    poll,

    async start(context) {

        return context.saveState(await baseline(context, lib.flag(context.properties.includeDrafts), lib.today()));
    },

    async tick(context) {

        const { events, includeDrafts } = context.properties;
        const state = context.state || {};
        if (!Array.isArray(state.known)) {
            // No baseline yet (a flow started before this version): take it now, report from the next tick.
            return context.saveState(await baseline(context, lib.flag(includeDrafts), lib.today()));
        }
        const result = await poll(context, state, { events, includeDrafts: lib.flag(includeDrafts) });
        if (!result) {
            return;
        }
        for (const output of result.outputs) {
            await context.sendJson(output, 'out');
        }
        return context.saveState(result.state);
    },

    async test(context) {

        const { events, includeDrafts } = context.properties;
        if (!lib.wantsChange(events, 'updated')) {
            throw new context.CancelError('Test data can only show a recently updated employee: the Employee API '
                + 'cannot tell which employees are new. Create an employee in Visma HR with the flow running.');
        }
        const record = await lib.latestChangedEmployee(context, { includeDrafts: lib.flag(includeDrafts) });
        if (!record) {
            throw new context.CancelError('No employee changed in the last 30 days to use as test data.');
        }
        return context.sendJson({ ...record, changeType: 'updated', actionDate: record.lastChange }, 'out');
    }
};
