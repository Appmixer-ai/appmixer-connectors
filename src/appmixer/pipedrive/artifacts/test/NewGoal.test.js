'use strict';

const assert = require('assert');
const NewGoal = require('../../crm/NewGoal/NewGoal');

const goal = (id, assigneeType) => ({
    id,
    owner_id: 987654,
    title: `Goal ${id}`,
    type: { name: 'deals_won', params: { pipeline_id: [5, 2] } },
    assignee: { id: 123456, type: assigneeType },
    interval: 'weekly',
    duration: { start: '2026-10-01', end: '2026-12-31' },
    expected_outcome: { target: 100, tracking_metric: 'quantity' },
    is_active: true,
    report_ids: ['f37bd66a2ab64d28ff6a9b6d2289813a']
});

/**
 * Mock context: goalsByType maps an assignee.type to the goals /goals/find returns for it.
 */
function mockContext(goalsByType, state = {}) {

    const context = {
        auth: { apiKey: 'test-token' },
        state,
        requests: [],
        sent: [],
        saved: null,
        CancelError: class extends Error {},
        async httpRequest(options) {
            context.requests.push(options);
            const type = options.params['assignee.type'];
            return { data: { success: true, data: { goals: goalsByType[type] || [] } } };
        },
        async sendJson(item, port) {
            context.sent.push({ item, port });
        },
        async saveState(newState) {
            context.saved = newState;
        }
    };
    return context;
}

describe('Pipedrive NewGoal', () => {

    it('queries /goals/find once per assignee type with the API token header', async () => {

        const context = mockContext({});
        await NewGoal.tick(context);
        assert.deepStrictEqual(context.requests.map(r => r.params['assignee.type']), ['person', 'company', 'team']);
        context.requests.forEach(r => {
            assert.strictEqual(r.method, 'GET');
            assert.strictEqual(r.url, 'https://api.pipedrive.com/v1/goals/find');
            assert.strictEqual(r.headers['x-api-token'], 'test-token');
        });
    });

    it('takes a baseline on the first tick and emits nothing', async () => {

        const context = mockContext({ person: [goal('a', 'person')], company: [goal('b', 'company')] });
        await NewGoal.tick(context);
        assert.strictEqual(context.sent.length, 0);
        assert.deepStrictEqual(context.saved, { goalIds: ['a', 'b'] });
    });

    it('emits new goals of every assignee type exactly once', async () => {

        const context = mockContext({
            person: [goal('a', 'person'), goal('p2', 'person')],
            company: [goal('b', 'company'), goal('c2', 'company')],
            // the same goal returned twice is emitted once
            team: [goal('t2', 'team'), goal('p2', 'person')]
        }, { goalIds: ['a', 'b'] });
        await NewGoal.tick(context);
        assert.deepStrictEqual(context.sent.map(s => s.item.id), ['p2', 'c2', 't2']);
        context.sent.forEach(s => assert.strictEqual(s.port, 'goal'));
        assert.deepStrictEqual(context.saved, { goalIds: ['a', 'p2', 'b', 'c2', 't2'] });
    });

    it('treats the legacy integer "known" state as no state (new baseline)', async () => {

        const context = mockContext({ person: [goal('a', 'person')] }, { known: [1, 2, 3] });
        await NewGoal.tick(context);
        assert.strictEqual(context.sent.length, 0);
        assert.deepStrictEqual(context.saved, { goalIds: ['a'] });
    });

    it('keeps the state when the API returns no goals while goals are known', async () => {

        const context = mockContext({}, { goalIds: ['a', 'b'] });
        await NewGoal.tick(context);
        assert.strictEqual(context.sent.length, 0);
        assert.strictEqual(context.saved, null);
    });

    it('throws when the API reports a failure', async () => {

        const context = mockContext({});
        context.httpRequest = async () => ({ data: { success: false, error: 'Unauthorized' } });
        await assert.rejects(NewGoal.tick(context), /Unauthorized/);
    });

    it('test() emits one goal in the tick() shape without saving state', async () => {

        const g = goal('t2', 'team');
        const context = mockContext({ person: [goal('a', 'person')], team: [g] });
        await NewGoal.test(context);
        assert.deepStrictEqual(context.sent, [{ item: g, port: 'goal' }]);
        assert.strictEqual(context.saved, null);
    });

    it('test() throws when there is no goal', async () => {

        const context = mockContext({});
        await assert.rejects(NewGoal.test(context), context.CancelError);
    });
});
