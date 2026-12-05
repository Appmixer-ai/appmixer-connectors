'use strict';

const lib = require('../lib');

const byCompleted = (a, b) => String(a.completedDateTime || '').localeCompare(String(b.completedDateTime || ''));
const isCompleted = task => task.percentComplete === 100;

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
            const completed = tasks.filter(isCompleted);

            const known = Array.isArray(context.state.completed) ? new Set(context.state.completed) : null;
            // A degraded answer (no tasks at all while completed tasks are known) must not
            // become the state: the next tick would fire every completed task again.
            if (known?.size && !tasks.length) {
                return;
            }

            if (known) {
                // The Planner API cannot sort, so a truncated read may leave tasks unread;
                // the floor keeps tasks completed long ago from firing when a later read reaches them.
                const { floor } = context.state;
                const newlyCompleted = completed
                    .filter(task => !known.has(task.id) && (!floor || task.completedDateTime > floor))
                    .sort(byCompleted);
                for (const task of newlyCompleted) {
                    await context.sendJson(lib.mapTask(task), 'out');
                }
            }

            const latest = completed.slice().sort(byCompleted).pop();
            await context.saveState({
                completed: completed.map(task => task.id),
                floor: truncated && latest ? latest.completedDateTime : null
            });
        } finally {
            lock?.unlock();
        }
    },

    async test(context) {

        const { planId } = context.properties;
        const { tasks } = await lib.listTasksForTrigger(context, planId, { maxPages: 1 });
        const latest = tasks.filter(isCompleted).sort(byCompleted).pop();
        if (!latest) {
            throw new context.CancelError('No completed task to use as test data. Complete a task first.');
        }
        return context.sendJson(lib.mapTask(latest), 'out');
    }
};
