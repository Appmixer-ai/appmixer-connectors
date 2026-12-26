'use strict';
/* eslint-disable no-underscore-dangle */

// google.calendar NewEvent / UpdatedEvent / DeletedEvent: issue #2838. tick() walked every page of
// events.list without a lock and saved `since` only after the last page, so overlapping ticks
// emitted the same events twice and a tick that never finished made every later tick replay the
// same backlog.

const assert = require('assert');
const path = require('path');
const Module = require('module');
const sinon = require('sinon');

const CALENDAR = path.join(__dirname, '../../../src/appmixer/google/calendar');

describe('google.calendar event triggers: locked, bounded, resumable tick', function() {

    let originalLoad;
    let listStub;
    let components;

    before(function() {
        // The Google connector's dependencies are installed per connector, not at the repo root.
        listStub = sinon.stub();
        const fakes = {
            '@googleapis/calendar': { calendar: () => ({ events: { list: listStub } }) },
            '@googleapis/oauth2': {
                auth: { OAuth2: function OAuth2() { this.setCredentials = () => {}; } }
            },
            'google-auth-library': { OAuth2Client: function OAuth2Client() {} }
        };
        originalLoad = Module._load;
        Module._load = function(request, ...rest) {
            if (Object.prototype.hasOwnProperty.call(fakes, request)) return fakes[request];
            return originalLoad.call(this, request, ...rest);
        };
        components = {
            NewEvent: require(path.join(CALENDAR, 'NewEvent/NewEvent.js')),
            UpdatedEvent: require(path.join(CALENDAR, 'UpdatedEvent/UpdatedEvent.js')),
            DeletedEvent: require(path.join(CALENDAR, 'DeletedEvent/DeletedEvent.js'))
        };
    });

    after(function() {
        Module._load = originalLoad;
        Object.keys(require.cache)
            .filter(file => file.startsWith(path.dirname(CALENDAR)))
            .forEach(file => delete require.cache[file]);
    });

    const SINCE = '2026-01-01T00:00:00.000Z';
    const LATER = '2026-01-02T00:00:00.000Z';

    // One event per page that fires for every trigger kind (created after the baseline for
    // NewEvent; the other two kinds get their own matching shape).
    const eventFor = (name, i) => {
        if (name === 'NewEvent') return { id: 'e' + i, created: LATER, updated: LATER };
        if (name === 'UpdatedEvent') return { id: 'e' + i, created: SINCE, updated: LATER };
        return { id: 'e' + i, status: 'cancelled', created: SINCE, updated: LATER };
    };

    let context;
    let lock;

    beforeEach(function() {
        listStub.reset();
        lock = { extend: sinon.stub().resolves(), unlock: sinon.stub().resolves() };
        context = {
            auth: { clientId: 'id', clientSecret: 'secret', accessToken: 'token', userId: 'u' },
            properties: { calendarId: 'cal-1' },
            componentId: 'component-1',
            state: { since: SINCE },
            lock: sinon.stub().resolves(lock),
            log: sinon.stub().resolves(),
            sendJson: sinon.stub().resolves()
        };
        context.loadState = sinon.stub().callsFake(async () => context.state);
        context.saveState = sinon.stub().callsFake(async state => { context.state = state; });
    });

    // A calendar with `total` pages of one event each.
    const servePages = (name, total) => {
        listStub.callsFake(async params => {
            const i = params.pageToken ? Number(params.pageToken.slice(1)) : 0;
            return { data: {
                items: [eventFor(name, i)],
                ...(i + 1 < total ? { nextPageToken: 'p' + (i + 1) } : {})
            } };
        });
    };

    ['NewEvent', 'UpdatedEvent', 'DeletedEvent'].forEach(name => {

        describe(name, function() {

            it('skips the tick when the previous one still holds the lock', async function() {
                context.lock.rejects(new Error('locked'));
                await components[name].tick(context);
                const [key, options] = context.lock.firstCall.args;
                assert.strictEqual(key, 'component-1');
                assert.strictEqual(options.maxRetryCount, 0);
                assert.strictEqual(listStub.callCount, 0);
                assert.strictEqual(context.saveState.callCount, 0);
            });

            it('reads at most 10 pages per tick, saves progress per page and continues on the next tick', async function() {
                servePages(name, 15);

                await components[name].tick(context);
                assert.strictEqual(listStub.callCount, 10);
                assert.strictEqual(context.sendJson.callCount, 10);
                assert.strictEqual(context.saveState.callCount, 10, 'state is saved after every page');
                assert.strictEqual(context.state.since, SINCE, 'baseline is kept until the walk ends');
                assert.strictEqual(context.state.pageToken, 'p10');
                assert(lock.extend.callCount >= 10, 'lock is re-armed before every page');
                assert.strictEqual(lock.unlock.callCount, 1);
                // Every call has a timeout and no client retries.
                listStub.getCalls().forEach(call => {
                    assert.deepStrictEqual(call.args[1], { timeout: 30000, retry: false });
                    assert.strictEqual(call.args[0].updatedMin, SINCE);
                });
                const walkStartedAt = context.state.walkStartedAt;

                await components[name].tick(context);
                assert.strictEqual(listStub.callCount, 15);
                assert.strictEqual(listStub.getCall(10).args[0].pageToken, 'p10');
                const ids = context.sendJson.getCalls().map(call => call.args[0].id);
                assert.deepStrictEqual(ids, Array.from({ length: 15 }, (_, i) => 'e' + i), 'no event twice');
                assert.deepStrictEqual(context.state, { since: walkStartedAt }, 'walk finished: baseline advances');
            });

            it('a tick that fails mid-walk does not replay the pages already done', async function() {
                servePages(name, 5);
                // The third page fails once (Google 5xx), then the calendar answers normally.
                listStub.onThirdCall().rejects(Object.assign(new Error('Backend Error'), { status: 503 }));

                await assert.rejects(components[name].tick(context), /Backend Error/);
                assert.strictEqual(context.state.pageToken, 'p2');
                assert.strictEqual(lock.unlock.callCount, 1);

                await components[name].tick(context);
                const ids = context.sendJson.getCalls().map(call => call.args[0].id);
                assert.deepStrictEqual(ids, ['e0', 'e1', 'e2', 'e3', 'e4']);
                assert.strictEqual(context.state.pageToken, undefined);
            });
        });
    });

    it('UpdatedEvent still ignores events created after the baseline', async function() {
        listStub.resolves({ data: { items: [{ id: 'new', created: LATER, updated: LATER }] } });
        await components.UpdatedEvent.tick(context);
        assert.strictEqual(context.sendJson.callCount, 0);
    });
});
