'use strict';

const lib = require('../lib');

const byCreated = (a, b) => String(a.createdDateTime || '').localeCompare(String(b.createdDateTime || ''));

module.exports = {

    async tick(context) {

        let lock;
        try {
            // A tick may read several pages; skip this one if the previous tick still runs.
            lock = await context.lock(context.componentId, { ttl: 5 * 60 * 1000, maxRetryCount: 0 });
        } catch (err) {
            return;
        }

        try {
            const { planId } = context.properties;
            const { tasks, truncated } = await lib.listTasksForTrigger(context, planId);

            const known = Array.isArray(context.state.known) ? new Set(context.state.known) : null;
            // A degraded answer (empty while tasks are known) must not become the state:
            // the next tick would fire every task again.
            if (known?.size && !tasks.length) {
                return;
            }

            if (known) {
                // The Planner API cannot sort, so a truncated read may leave old tasks unread;
                // the floor keeps those from firing as new when a later read reaches them.
                const { floor } = context.state;
                const newTasks = tasks
                    .filter(task => !known.has(task.id) && (!floor || task.createdDateTime > floor))
                    .sort(byCreated);
                for (const task of newTasks) {
                    await context.sendJson(lib.mapTask(task), 'out');
                }
            }

            const newest = tasks.slice().sort(byCreated).pop();
            await context.saveState({
                known: tasks.map(task => task.id),
                floor: truncated && newest ? newest.createdDateTime : null
            });
        } finally {
            lock?.unlock();
        }
    },

    async test(context) {

        const { planId } = context.properties;
        const { tasks } = await lib.listTasksForTrigger(context, planId, { maxPages: 1 });
        const newest = tasks.slice().sort(byCreated).pop();
        if (!newest) {
            throw new context.CancelError(planId
                ? 'The plan has no tasks to use as test data. Create a task in the plan first.'
                : 'No tasks are assigned to you to use as test data. Assign a task to yourself first.');
        }
        return context.sendJson(lib.mapTask(newest), 'out');
    }
};
