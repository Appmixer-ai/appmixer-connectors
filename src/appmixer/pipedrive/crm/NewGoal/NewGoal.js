'use strict';

const GOALS_URL = 'https://api.pipedrive.com/v1/goals/find';

// GET /goals/find has no "everyone" switch: without a filter it returns only the
// current user's goals. Filtering by assignee.type returns everyone's goals of that type.
const ASSIGNEE_TYPES = ['person', 'company', 'team'];

/**
 * Active goals of every assignee type, deduplicated by id, in the order the API returns them.
 * Shared by tick() and test() so both emit the same shape.
 * @param {Object} context
 * @returns {Promise<Array<Object>>}
 */
async function findGoals(context) {

    const goals = new Map();
    for (const assigneeType of ASSIGNEE_TYPES) {
        const { data } = await context.httpRequest({
            method: 'GET',
            url: GOALS_URL,
            params: { 'assignee.type': assigneeType },
            headers: { 'x-api-token': context.auth.apiKey }
        });
        if (!data || data.success === false) {
            throw new Error(`Pipedrive goals/find (assignee.type=${assigneeType}) failed: ${data?.error || 'empty response'}`);
        }
        for (const goal of data.data?.goals || []) {
            if (goal && goal.id && !goals.has(goal.id)) {
                goals.set(goal.id, goal);
            }
        }
    }
    return Array.from(goals.values());
}

/**
 * NewGoal trigger.
 * @extends {Component}
 */
module.exports = {

    async tick(context) {

        const goals = await findGoals(context);

        // Goal ids are string hashes now. The state key changed from "known" (integer ids
        // of the removed GET /goals) to "goalIds", so the first tick after the upgrade
        // takes a new baseline instead of firing every existing goal.
        const stored = context.state.goalIds;
        const known = Array.isArray(stored) ? new Set(stored) : null;

        // An empty answer while goals are known is not stored: the next tick would fire them all again.
        if (known?.size && !goals.length) {
            return;
        }

        for (const goal of goals) {
            if (known && !known.has(goal.id)) {
                await context.sendJson(goal, 'goal');
            }
        }
        await context.saveState({ goalIds: goals.map(goal => goal.id) });
    },

    async test(context) {

        // Goals carry no creation time; the last goal of the merged list is used as the example.
        const goals = await findGoals(context);
        if (!goals.length) {
            throw new context.CancelError('No active goal found in Pipedrive. Add a goal (Insights > Goals) to use it as test data.');
        }
        return context.sendJson(goals[goals.length - 1], 'goal');
    }
};
