'use strict';

const assert = require('assert');
const sinon = require('sinon');
const { createMockContext, createMutexLock } = require('../../../../../../test/utils');

const Each = require('../../Each/Each');
const ContinueEach = require('../../ContinueEach/ContinueEach');

/**
 * A stand-in for the engine side of an engine-tracked loop (Appmixer-ai/appmixer-core#4403): the
 * context.loop API of the Each (role 'start') and of the Continue Each (role 'end'), the flow state
 * and the timeouts, shared by every receive() call.
 */
function createEngine() {

    const flowState = {};
    const timeouts = [];
    const emitted = new Map();
    const sentAt = [];
    const starts = [];
    const results = [];
    const lockFn = createMutexLock();
    let loopCounter = 0;
    const loopsByMessage = {};

    const base = (messages, id) => {
        const context = createMockContext({ id, messages, properties: {} });
        context.componentId = 'each-1';
        context.flowId = 'flow-1';
        context.log = sinon.stub();
        context.lock = sinon.spy(lockFn);
        context.flow = {
            stateGet: sinon.spy(async key => flowState[key]),
            stateSet: sinon.spy(async (key, value) => { flowState[key] = value; }),
            stateUnset: sinon.spy(async key => { delete flowState[key]; })
        };
        context.setTimeout = sinon.spy(async (content, ms) => {
            timeouts.push({ content, ms, firesAt: Date.now() + Math.max(ms, 60000) });
            return 'timeout-' + timeouts.length;
        });
        context.callAppmixer = sinon.stub().rejects(new Error('No API call expected in an engine-tracked loop'));
        return context;
    };

    const each = (messages, id = 'in-msg-1') => {
        const context = base(messages, id);
        context.loop = {
            role: 'start',
            start: sinon.spy(async ({ count, sequential }) => {
                starts.push({ count, sequential });
                const resumed = id in loopsByMessage;
                loopsByMessage[id] = loopsByMessage[id] || 'loop-' + (++loopCounter);
                return { loopId: loopsByMessage[id], resumed };
            }),
            sendItem: sinon.spy(async (loopId, index, item) => {
                const key = loopId + ':' + index;
                if (emitted.has(key)) {
                    return false;
                }
                emitted.set(key, item);
                sentAt.push(Date.now());
                return true;
            })
        };
        return context;
    };

    const continueEach = (messages, id = 'ce-msg-1') => {
        const context = base(messages, id);
        context.componentId = 'continue-each-1';
        context.loop = { role: 'end', setResult: sinon.spy(entry => { results.push(entry); }) };
        return context;
    };

    const items = loopId => Array.from(emitted.entries())
        .filter(([key]) => key.startsWith(loopId + ':'))
        .map(([, item]) => item);

    return { flowState, timeouts, emitted, sentAt, starts, results, each, continueEach, items };
}

const itemFinished = (loopId, index, status = 'completed') => ({
    loop: { content: { event: 'itemFinished', loopId, index, status } }
});

describe('Each - engine-tracked loop (context.loop)', () => {

    const timers = sinon.createSandbox();
    let clock;
    let pumping;

    beforeEach(() => {
        clock = timers.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        pumping = true;
        const pump = () => {
            if (!pumping) return;
            clock.next();
            setImmediate(pump);
        };
        setImmediate(pump);
    });

    afterEach(() => {
        pumping = false;
        timers.restore();
        sinon.restore();
    });

    describe('parallel', () => {

        it('should open the loop and send every item through sendItem, keeping nothing', async () => {
            const engine = createEngine();
            const context = engine.each({ in: { content: { list: ['a', 'b', 'c'] } } });

            await Each.receive(context);

            assert.deepStrictEqual(engine.starts, [{ count: 3, sequential: false }]);
            assert.deepStrictEqual(engine.items('loop-1'), [
                { index: 0, value: 'a', count: 3, correlationId: 'in-msg-1' },
                { index: 1, value: 'b', count: 3, correlationId: 'in-msg-1' },
                { index: 2, value: 'c', count: 3, correlationId: 'in-msg-1' }
            ]);
            // Not sendJson: an item sent that way is not tracked. And no 'done' in this mode.
            assert.ok(context.sendJson.notCalled);
            assert.ok(context.setTimeout.notCalled);
            assert.deepStrictEqual(engine.flowState, {});
        });

        it('should not emit anything twice when the engine re-delivers in', async () => {
            const engine = createEngine();
            await Each.receive(engine.each({ in: { content: { list: ['a', 'b', 'c'] } } }));
            const retry = engine.each({ in: { content: { list: ['a', 'b', 'c'] } } });

            await Each.receive(retry);

            assert.strictEqual(engine.emitted.size, 3);
            assert.strictEqual(retry.loop.sendItem.callCount, 3);
            assert.ok(retry.sendJson.notCalled);
        });

        it('should let a sendItem error fail the message (the engine retries it)', async () => {
            const engine = createEngine();
            const context = engine.each({ in: { content: { list: ['a', 'b'] } } });
            const original = context.loop.sendItem;
            context.loop.sendItem = sinon.spy(async (loopId, index, item) => {
                if (index === 1) throw new Error('broker down');
                return original(loopId, index, item);
            });

            await assert.rejects(() => Each.receive(context), /broker down/);
        });

        it('should keep the delay between items across batches, and clean up after the last one', async function() {
            this.timeout(20000);
            const engine = createEngine();
            const list = Array.from({ length: 400 }, (_, i) => i);

            await Each.receive(engine.each({ in: { content: { list, delay: 1000 } } }));
            // The list is kept (before the first item) for the batches driven by timeouts.
            for (let delivered = 0; delivered < engine.timeouts.length; delivered++) {
                const timeout = engine.timeouts[delivered];
                const wait = timeout.firesAt - Date.now();
                if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
                await Each.receive(engine.each({ timeout: { content: timeout.content } }, 'timeout-msg'));
            }

            assert.deepStrictEqual(engine.items('loop-1').map(item => item.index), list);
            const gaps = engine.sentAt.slice(1).map((t, i) => t - engine.sentAt[i]);
            assert.ok(Math.max(...gaps) <= 1010, 'max gap ' + Math.max(...gaps));
            assert.ok(Math.min(...gaps) >= 1000, 'min gap ' + Math.min(...gaps));
            assert.strictEqual(engine.timeouts.length, 2);
            assert.deepStrictEqual(engine.flowState, {});
        });

        it('should ignore the timeout of a batch that was retried', async () => {
            const engine = createEngine();
            engine.flowState['each-loop:loop-1'] = { items: ['a', 'b', 'c'], count: 3, delay: 5, sequential: false };
            engine.flowState['each-loop-progress:loop-1'] = { next: 1, token: 'current' };
            const context = engine.each({ timeout: { content: { tracked: true, loopId: 'loop-1', next: 1, token: 'old' } } });

            await Each.receive(context);

            assert.ok(context.loop.sendItem.notCalled);
        });

        it('should resume the loop when the timeout that started a failed last batch is re-delivered', async () => {
            const engine = createEngine();
            engine.flowState['each-loop:loop-1'] = { items: ['a', 'b', 'c'], count: 3, delay: 5, sequential: false };
            engine.flowState['each-loop-progress:loop-1'] = { next: 1, token: 't1' };
            const timeout = { timeout: { content: { tracked: true, loopId: 'loop-1', next: 1, token: 't1' } } };

            // The batch plans to finish the list (no timeout of its own) and its sendItem throws.
            const failing = engine.each(timeout, 'timeout-msg');
            failing.loop.sendItem = sinon.stub().rejects(new Error('broker down'));
            await assert.rejects(() => Each.receive(failing), /broker down/);
            assert.notStrictEqual(engine.flowState['each-loop-progress:loop-1'].token, 't1');

            // The engine re-delivers the same timeout: the loop continues and finishes.
            await Each.receive(engine.each(timeout, 'timeout-msg'));

            assert.deepStrictEqual(engine.items('loop-1').map(item => item.index), [1, 2]);
            assert.deepStrictEqual(engine.flowState, {});
        });
    });

    describe('sequential', () => {

        it('should keep the list before sending item 0, and send each next item on itemFinished', async () => {
            const engine = createEngine();
            const start = engine.each({ in: { content: { list: ['a', 'b', 'c'], sequential: true } } });

            await Each.receive(start);

            assert.deepStrictEqual(engine.starts, [{ count: 3, sequential: true }]);
            assert.ok(start.flow.stateSet.calledBefore(start.loop.sendItem));
            assert.deepStrictEqual(engine.items('loop-1').map(item => item.value), ['a']);

            await Each.receive(engine.each(itemFinished('loop-1', 0), 'signal-0'));
            assert.deepStrictEqual(engine.items('loop-1').map(item => item.value), ['a', 'b']);
            assert.ok(engine.flowState['each-loop:loop-1'], 'list kept while items remain');

            // The last item is out: the list is removed, nothing is left behind.
            await Each.receive(engine.each(itemFinished('loop-1', 1, 'failed'), 'signal-1'));
            assert.deepStrictEqual(engine.items('loop-1').map(item => item.value), ['a', 'b', 'c']);
            assert.deepStrictEqual(engine.flowState, {});

            // The last item finishing needs nothing more.
            const last = engine.each(itemFinished('loop-1', 2), 'signal-2');
            await Each.receive(last);
            assert.ok(last.loop.sendItem.notCalled);
            assert.ok(last.sendJson.notCalled, 'no done in an engine-tracked loop');
        });

        it('should not send an item twice on a repeated itemFinished signal', async () => {
            const engine = createEngine();
            await Each.receive(engine.each({ in: { content: { list: ['a', 'b', 'c'], sequential: true } } }));

            await Each.receive(engine.each(itemFinished('loop-1', 0), 'signal-0'));
            await Each.receive(engine.each(itemFinished('loop-1', 0), 'signal-0-again'));

            assert.strictEqual(engine.emitted.size, 2);
        });

        it('should wait the delay between an item finishing and the next item, in-process', async () => {
            const engine = createEngine();
            await Each.receive(engine.each({ in: { content: { list: ['a', 'b'], sequential: true, delay: 1500 } } }));
            const finishedAt = Date.now();

            const signal = engine.each(itemFinished('loop-1', 0), 'signal-0');
            await Each.receive(signal);

            assert.strictEqual(engine.sentAt[1] - finishedAt, 1500);
            // Not a context.setTimeout: the engine would round it up to a minute.
            assert.ok(signal.setTimeout.notCalled);
        });

        it('should keep nothing for a list of one item', async () => {
            const engine = createEngine();
            await Each.receive(engine.each({ in: { content: { list: ['a'], sequential: true } } }));

            assert.strictEqual(engine.emitted.size, 1);
            assert.deepStrictEqual(engine.flowState, {});
        });

        it('should ignore a signal for a loop it does not know (parallel, or over)', async () => {
            const engine = createEngine();
            const context = engine.each(itemFinished('loop-9', 0));

            await Each.receive(context);

            assert.ok(context.loop.sendItem.notCalled);
            assert.ok(context.sendJson.notCalled);
        });
    });

    it('should open an empty loop for an empty list and send nothing (the engine completes it)', async () => {
        for (const list of [[], null, undefined, '', '[]']) {
            const engine = createEngine();
            const context = engine.each({ in: { content: { list, sequential: true } } });

            await Each.receive(context);

            assert.deepStrictEqual(engine.starts, [{ count: 0, sequential: true }]);
            assert.ok(context.loop.sendItem.notCalled);
            assert.ok(context.sendJson.notCalled);
        }
    });

    it('should fail a non-array list before any loop is opened', async () => {
        for (const list of [{ key: 'value' }, 42, '{"a":1}', true]) {
            const engine = createEngine();
            const context = engine.each({ in: { content: { list } } });

            await assert.rejects(() => Each.receive(context), err => {
                assert.ok(err instanceof context.CancelError);
                assert.match(err.message, /must be an array/);
                return true;
            });
            assert.ok(context.loop.start.notCalled);
            assert.ok(context.sendJson.notCalled);
        }
    });

    it('should not use the webhook confirmation or the Item Timeout', async () => {
        const engine = createEngine();
        const context = engine.each({ in: { content: { list: ['a', 'b'], sequential: true, itemTimeout: 60 } } });
        context.getWebhookUrl = sinon.stub().throws(new Error('not expected'));

        await Each.receive(context);

        assert.ok(context.setTimeout.notCalled);
        assert.ok(context.callAppmixer.notCalled);
    });
});

describe('Each - non-array input without context.loop', () => {

    afterEach(() => sinon.restore());

    it('should throw a clear CancelError instead of a silent done with count 0', async () => {
        for (const sequential of [false, true]) {
            const context = createMockContext({
                id: 'msg-1',
                messages: { in: { content: { list: { key: 'value' }, sequential } } },
                properties: {}
            });
            context.setMaxWait = sinon.stub().resolves();

            await assert.rejects(() => Each.receive(context), err => {
                assert.ok(err instanceof context.CancelError);
                assert.match(err.message, /must be an array or a JSON array string, but it is an object/);
                return true;
            });
            assert.ok(context.sendJson.notCalled);
            // Nothing will wait for the loop: the continuity scope is let go.
            assert.ok(context.setMaxWait.calledOnce);
        }
    });

    it('should still treat an empty value as an empty loop', async () => {
        for (const list of [null, undefined, '', '  ', 'null']) {
            const context = createMockContext({ id: 'msg-1', messages: { in: { content: { list } } }, properties: {} });

            await Each.receive(context);

            assert.deepStrictEqual(context.sendJson.firstCall.args, [{ count: 0, correlationId: 'msg-1', result: [] }, 'done']);
        }
    });
});

describe('Continue Each - engine-tracked loop (context.loop)', () => {

    afterEach(() => sinon.restore());

    it('should record the entry with setResult and emit nothing per item, without Correlation ID or Index', async () => {
        const engine = createEngine();
        const context = engine.continueEach({
            in: { content: { result: { ADD: [{ name: 'id', value: '1001' }, { name: 'missing' }] } } }
        });

        await ContinueEach.receive(context);

        assert.deepStrictEqual(engine.results, [{ id: '1001', missing: null }]);
        assert.ok(context.sendJson.notCalled);
        assert.ok(context.callAppmixer.notCalled);
    });

    it('should record an empty entry when nothing is added to the result', async () => {
        const engine = createEngine();
        await ContinueEach.receive(engine.continueEach({ in: { content: {} } }));
        assert.deepStrictEqual(engine.results, [{}]);
    });

    it('should emit the summary once on the loop-complete signal', async () => {
        const engine = createEngine();
        const summary = {
            event: 'complete',
            loopId: 'loop-1',
            result: [{ id: '1' }, null, { id: '3' }],
            count: 3,
            completed: 2,
            dropped: 0,
            failed: 1,
            errors: [{ index: 1, message: 'Request failed' }]
        };
        const context = engine.continueEach({ loop: { content: summary } });

        await ContinueEach.receive(context);

        assert.ok(context.sendJson.calledOnce);
        const [content, port] = context.sendJson.firstCall.args;
        assert.strictEqual(port, 'out');
        // eslint-disable-next-line no-unused-vars
        const { event, ...rest } = summary;
        assert.deepStrictEqual(content, rest);
    });

    it('should emit result: [] for an empty loop', async () => {
        const engine = createEngine();
        const context = engine.continueEach({ loop: { content: { event: 'complete', loopId: 'loop-1', result: [], count: 0, completed: 0, dropped: 0, failed: 0, errors: [] } } });

        await ContinueEach.receive(context);

        assert.deepStrictEqual(context.sendJson.firstCall.args[0].result, []);
        assert.strictEqual(context.sendJson.firstCall.args[0].count, 0);
    });

    it('should ignore a repeated loop-complete signal (at-least-once delivery), but not another loop', async () => {
        const engine = createEngine();
        const complete = loopId => ({ loop: { content: { event: 'complete', loopId, result: [], count: 0, completed: 0, dropped: 0, failed: 0, errors: [] } } });

        const first = engine.continueEach(complete('loop-1'));
        const again = engine.continueEach(complete('loop-1'));
        const other = engine.continueEach(complete('loop-2'));
        await ContinueEach.receive(first);
        await ContinueEach.receive(again);
        await ContinueEach.receive(other);

        assert.ok(first.sendJson.calledOnce);
        assert.ok(again.sendJson.notCalled);
        assert.ok(other.sendJson.calledOnce);
    });

    it('should forget emitted loops after an hour, so the record stays small', async () => {
        const engine = createEngine();
        engine.flowState['continue-each-emitted:continue-each-1'] = { 'old-loop': Date.now() - 2 * 60 * 60 * 1000 };
        const complete = { loop: { content: { event: 'complete', loopId: 'loop-1', result: [], count: 0 } } };

        await ContinueEach.receive(engine.continueEach(complete));

        assert.deepStrictEqual(Object.keys(engine.flowState['continue-each-emitted:continue-each-1']), ['loop-1']);
    });

    it('should ignore other loop signals', async () => {
        const engine = createEngine();
        const context = engine.continueEach(itemFinished('loop-1', 0));

        await ContinueEach.receive(context);

        assert.ok(context.sendJson.notCalled);
    });

    it('should still require a Correlation ID without context.loop (1.0 behaviour)', async () => {
        const context = createMockContext({ messages: { in: { content: { index: 0 } } }, properties: {} });

        await assert.rejects(() => ContinueEach.receive(context), /Correlation ID is required/);
    });
});
