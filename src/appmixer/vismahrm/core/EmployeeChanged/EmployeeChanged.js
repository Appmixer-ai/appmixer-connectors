'use strict';

const lib = require('../../lib');

// A delivered change is emitted once even when Visma sends it again (retry policy of the subscription).
const DEDUPE_TTL_MS = 10 * 60 * 1000;

const eventName = (context) => lib.employeeChangedEvent(lib.credentials(context).tenantId);

/**
 * The output of one change of the webhook payload ({ id, isDeleted, actionDate }), or null when nothing
 * is emitted for it. The payload carries IDs only: the employee is read with the trigger's own account,
 * so only an employee of the account's tenant is ever emitted. New or updated is decided by the known
 * set: an employee the trigger has not seen before is new.
 */
const toChange = async (context, change, known, { includeDrafts }) => {

    if (change.isDeleted) {
        known.delete(change.id);
        return { id: change.id, changeType: 'deleted', actionDate: change.actionDate };
    }
    const employee = await lib.getEmployee(context, change.id);
    if (!employee || (employee.isDraft === true && !includeDrafts)) {
        // Deleted meanwhile, or a draft the trigger skips: a draft that becomes an employee is new then.
        return null;
    }
    const changeType = known.has(change.id) ? 'updated' : 'created';
    known.add(change.id);
    return { ...lib.toEmployeeRecord(employee), changeType, actionDate: change.actionDate };
};

module.exports = {

    toChange,

    async start(context) {

        // The employees that exist now: a change of one of them is an update. Reading them also checks the
        // account's tenant and connection key before the listener is registered.
        const { employees, truncated } = await lib.employeeBaseline(context, {
            includeDrafts: lib.flag(context.properties.includeDrafts)
        });
        if (truncated) {
            await context.log({ step: 'More employees than the baseline reads: some updates may be reported as new.' });
        }
        await context.saveState({ known: employees.map(item => item.id).filter(Boolean) });
        return context.addListener(eventName(context), {});
    },

    async stop(context) {

        return context.removeListener(eventName(context));
    },

    async receive(context) {

        if (!context.messages.webhook) {
            return;
        }
        // Delivered by the plugin route (routes.js) after it verified the Visma signature and scoped the
        // event to this account's tenant.
        const { employees = [] } = context.messages.webhook.content.data || {};
        const { events, includeDrafts } = context.properties;

        let lock;
        try {
            lock = await context.lock(context.componentId, { ttl: 60 * 1000, retryDelay: 500, maxRetryCount: 30 });
            const state = await context.loadState() || {};
            const known = new Set(Array.isArray(state.known) ? state.known : []);
            const changes = employees.slice()
                .sort((a, b) => String(a.actionDate || '').localeCompare(String(b.actionDate || '')));
            const outputs = [];
            for (const change of changes) {
                const key = 'vismahrm-employee-changed:' + context.componentId + ':' + change.id + ':' + change.actionDate;
                if (await context.staticCache.get(key)) {
                    continue;
                }
                await context.staticCache.set(key, true, DEDUPE_TTL_MS);
                const output = await toChange(context, change, known, { includeDrafts: lib.flag(includeDrafts) });
                if (output && lib.wantsChange(events, output.changeType)) {
                    outputs.push(output);
                }
            }
            await context.saveState({ ...state, known: [...known] });
            for (const output of outputs) {
                await context.sendJson(output, 'out');
            }
        } finally {
            lock && lock.unlock();
        }
        return context.response();
    },

    async test(context) {

        const { events, includeDrafts } = context.properties;
        if (!lib.wantsChange(events, 'updated')) {
            throw new context.CancelError('Test data can only show a recently updated employee: the Employee API '
                + 'cannot tell which employees are new or deleted. Create or delete an employee in Visma HR with the flow running.');
        }
        const record = await lib.latestChangedEmployee(context, { includeDrafts: lib.flag(includeDrafts) });
        if (!record) {
            throw new context.CancelError('No employee changed in the last 30 days to use as test data.');
        }
        return context.sendJson({ ...record, changeType: 'updated', actionDate: record.lastChange }, 'out');
    }
};
