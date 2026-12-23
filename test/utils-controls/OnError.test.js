'use strict';

const assert = require('assert');
const path = require('path');
const sinon = require('sinon');
const { createMockContext } = require('../utils');

const OnError = require(path.join(__dirname, '../../src/appmixer/utils/controls/OnError/OnError.js'));

describe('utils.controls.OnError', function() {

    let context;

    beforeEach(function() {
        context = createMockContext({
            flowId: 'flow-1',
            flowInfo: { flowName: 'My flow' },
            state: {},
            properties: {},
            config: {}
        });
        // The OnError component itself; 'componentId-1' (label 'Foo') is another component of the flow.
        context.componentId = 'onerror-1';
        context.lock = sinon.stub().resolves({ unlock: sinon.stub(), extend: sinon.stub().resolves() });
    });

    it('does not throw when the /logs request fails, and keeps the saved position', async function() {
        context.callAppmixer = sinon.stub().rejects(new Error('Request failed with status code 500'));

        await OnError.tick(context);

        assert.strictEqual(context.callAppmixer.callCount, 1);
        assert.strictEqual(context.sendArray.callCount, 0);
        assert.strictEqual(context.saveState.callCount, 0);
        assert.ok(context.log.calledWithMatch({ step: 'logs-request-failed' }));
    });

    it('still sends the errors of the flow and saves the last position', async function() {
        const hits = [{ _id: 'log-1', gridTimestamp: '2026-01-01T00:00:00.000Z', componentId: 'componentId-1', msg: 'boom' }];
        context.callAppmixer = sinon.stub();
        context.callAppmixer.onFirstCall().resolves({ hits });
        context.callAppmixer.onSecondCall().resolves({ hits: [] });

        await OnError.tick(context);

        assert.strictEqual(context.sendArray.callCount, 1);
        const [sent, port] = context.sendArray.firstCall.args;
        assert.strictEqual(port, 'out');
        assert.strictEqual(sent[0].flowName, 'My flow');
        assert.strictEqual(sent[0].componentLabel, 'Foo');
        assert.deepStrictEqual(context.saveState.firstCall.args[0], {
            lastLogId: 'log-1',
            gridTimestamp: '2026-01-01T00:00:00.000Z'
        });
    });

    it('skips the tick without an error when the previous tick still holds the lock', async function() {
        context.lock = sinon.stub().rejects(new Error('Exceeded 0 attempts to lock the resource'));
        context.callAppmixer = sinon.stub().resolves({ hits: [] });

        await OnError.tick(context);

        assert.strictEqual(context.callAppmixer.callCount, 0);
        assert.strictEqual(context.sendArray.callCount, 0);
        assert.ok(context.log.calledWithMatch({ step: 'lock-busy' }));
    });

    it('stops the tick without an error when the lock cannot be extended, and unlocks', async function() {
        const lock = { unlock: sinon.stub(), extend: sinon.stub().rejects(new Error('Unable to fully extend lock')) };
        context.lock = sinon.stub().resolves(lock);
        context.callAppmixer = sinon.stub().resolves({
            hits: [{ _id: 'log-1', gridTimestamp: '2026-01-01T00:00:00.000Z', componentId: 'componentId-1', msg: 'boom' }]
        });

        await OnError.tick(context);

        assert.strictEqual(context.sendArray.callCount, 0);
        assert.strictEqual(context.saveState.callCount, 0);
        assert.strictEqual(lock.unlock.callCount, 1);
        assert.ok(context.log.calledWithMatch({ step: 'lock-extend-failed' }));
    });

    it('does not send errors of the OnError component itself, but moves past them', async function() {
        const hits = [
            { _id: 'log-1', gridTimestamp: '2026-01-01T00:00:00.000Z', componentId: 'onerror-1', msg: 'on tick failed' },
            { _id: 'log-2', gridTimestamp: '2026-01-01T00:00:01.000Z', componentId: 'componentId-1', msg: 'boom' },
            { _id: 'log-3', gridTimestamp: '2026-01-01T00:00:02.000Z', componentId: 'onerror-1', msg: 'on tick failed' }
        ];
        context.callAppmixer = sinon.stub();
        context.callAppmixer.onFirstCall().resolves({ hits });
        context.callAppmixer.onSecondCall().resolves({ hits: [] });

        await OnError.tick(context);

        assert.strictEqual(context.sendArray.callCount, 1);
        const [sent] = context.sendArray.firstCall.args;
        assert.deepStrictEqual(sent.map(e => e['_id']), ['log-2']);
        assert.deepStrictEqual(context.saveState.firstCall.args[0], {
            lastLogId: 'log-3',
            gridTimestamp: '2026-01-01T00:00:02.000Z'
        });
    });

    it('sends nothing and saves the position when a page holds only its own errors', async function() {
        const hits = [{ _id: 'log-1', gridTimestamp: '2026-01-01T00:00:00.000Z', componentId: 'onerror-1', msg: 'on tick failed' }];
        context.callAppmixer = sinon.stub();
        context.callAppmixer.onFirstCall().resolves({ hits });
        context.callAppmixer.onSecondCall().resolves({ hits: [] });

        await OnError.tick(context);

        assert.strictEqual(context.sendArray.callCount, 0);
        assert.deepStrictEqual(context.saveState.firstCall.args[0], {
            lastLogId: 'log-1',
            gridTimestamp: '2026-01-01T00:00:00.000Z'
        });
    });

    it('test() skips its own errors and returns the newest error of another component', async function() {
        context.callAppmixer = sinon.stub().resolves({
            hits: [
                { _id: 'log-3', componentId: 'onerror-1', msg: 'on tick failed' },
                { _id: 'log-2', componentId: 'componentId-1', msg: 'boom' }
            ]
        });

        await OnError.test(context);

        assert.strictEqual(context.sendJson.callCount, 1);
        const [sent, port] = context.sendJson.firstCall.args;
        assert.strictEqual(port, 'out');
        assert.strictEqual(sent['_id'], 'log-2');
        assert.strictEqual(sent.componentLabel, 'Foo');
    });
});
