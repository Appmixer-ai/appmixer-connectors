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
});
