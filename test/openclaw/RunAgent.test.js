'use strict';

const assert = require('assert');
const path = require('path');
const { createMockContext } = require('../utils');

const RunAgent = require(path.join(__dirname, '../../src/appmixer/openclaw/core/RunAgent/RunAgent.js'));
const RunTask = require(path.join(__dirname, '../../src/appmixer/openclaw/core/RunTask/RunTask.js'));

function makeContext() {

    const context = createMockContext({
        auth: { gatewayUrl: 'https://openclaw.example.com', secret: 'test-secret' }
    });
    context.httpRequest.resolves({ status: 202, data: { ok: true, jobId: 'job-1', runId: 'run-1', sessionKey: 's-1' } });
    return context;
}

async function call(context, component, input) {

    context.messages = { in: { content: input } };
    await component.receive(context);
    const { data } = context.httpRequest.firstCall.args[0];
    return new URL(data.callbackUrl);
}

async function callback(context, component, query, data = { jobId: 'job-1', final: true, status: 'ok', output: 'hi' }) {

    context.messages = { webhook: { content: { query, data } } };
    context.sendJson.resetHistory();
    context.response.resetHistory();
    await component.receive(context);
}

describe('openclaw Run Agent / Run Task callback signature', function() {

    it('sends Out and accepts a callback to the URL it handed out', async function() {

        const context = makeContext();
        const url = await call(context, RunAgent, { agent: 'main', message: 'hello', correlationId: 'c-1' });
        assert.strictEqual(context.httpRequest.firstCall.args[0].url, 'https://openclaw.example.com/plugins/flow-bridge/run');
        assert.strictEqual(context.sendJson.firstCall.args[1], 'out');
        assert.strictEqual(context.sendJson.firstCall.args[0].jobId, 'job-1');

        const query = Object.fromEntries(url.searchParams.entries());
        assert.ok(query.echo);
        assert.match(query.sig, /^[0-9a-f]{64}$/);

        await callback(context, RunAgent, query);
        assert.strictEqual(context.sendJson.callCount, 1);
        const [out, port] = context.sendJson.firstCall.args;
        assert.strictEqual(port, 'done');
        assert.strictEqual(out.agent, 'main');
        assert.strictEqual(out.correlationId, 'c-1');
        assert.strictEqual(out.output, 'hi');
        assert.strictEqual(out.callId, undefined);
        assert.deepStrictEqual(context.response.firstCall.args, [{ ok: true }]);
    });

    it('sends Progress for a non-final callback', async function() {

        const context = makeContext();
        const url = await call(context, RunTask, { task: 'report', parameters: '{"day":"monday"}' });
        assert.deepStrictEqual(context.httpRequest.firstCall.args[0].data.params, { day: 'monday' });
        await callback(context, RunTask, Object.fromEntries(url.searchParams.entries()), { jobId: 'job-1', final: false, message: 'working' });
        assert.strictEqual(context.sendJson.firstCall.args[1], 'progress');
        assert.strictEqual(context.sendJson.firstCall.args[0].task, 'report');
        assert.strictEqual(context.sendJson.firstCall.args[0].message, 'working');
    });

    it('keeps no secret in component state', async function() {

        const context = makeContext();
        await call(context, RunAgent, { agent: 'main', message: 'hello' });
        assert.strictEqual(context.stateSet.callCount, 0);
    });

    it('accepts a callback after a flow restart wiped the component state', async function() {

        const context = makeContext();
        const url = await call(context, RunAgent, { agent: 'main', message: 'hello', correlationId: 'c-1' });
        const restarted = makeContext();
        await callback(restarted, RunAgent, Object.fromEntries(url.searchParams.entries()));
        assert.strictEqual(restarted.sendJson.callCount, 1);
        assert.strictEqual(restarted.sendJson.firstCall.args[0].correlationId, 'c-1');
    });

    it('rejects a callback signed for another component or another plugin secret', async function() {

        const context = makeContext();
        const query = Object.fromEntries((await call(context, RunAgent, { agent: 'main', message: 'hello' })).searchParams.entries());

        const otherComponent = makeContext();
        otherComponent.componentId = 'componentId-2';
        await callback(otherComponent, RunAgent, query);
        assert.strictEqual(otherComponent.sendJson.callCount, 0);
        assert.strictEqual(otherComponent.response.firstCall.args[1], 403);

        const otherSecret = makeContext();
        otherSecret.auth.secret = 'rotated-secret';
        await callback(otherSecret, RunAgent, query);
        assert.strictEqual(otherSecret.sendJson.callCount, 0);
        assert.strictEqual(otherSecret.response.firstCall.args[1], 403);
    });

    it('refuses the call when the account has no plugin secret', async function() {

        const context = makeContext();
        context.auth.secret = '';
        context.messages = { in: { content: { agent: 'main', message: 'hello' } } };
        await assert.rejects(() => RunAgent.receive(context), /no plugin secret/);
        assert.strictEqual(context.httpRequest.callCount, 0);
    });

    it('rejects a forged echo without a signature', async function() {

        const context = makeContext();
        await callback(context, RunAgent, { echo: JSON.stringify({ agent: 'x', correlationId: 'y' }) });
        assert.strictEqual(context.sendJson.callCount, 0);
        assert.strictEqual(context.response.firstCall.args[1], 403);
    });

    it('rejects a tampered echo with the signature of another one', async function() {

        const context = makeContext();
        const url = await call(context, RunAgent, { agent: 'main', message: 'hello', correlationId: 'c-1' });
        const echo = JSON.parse(url.searchParams.get('echo'));
        const forged = JSON.stringify({ ...echo, correlationId: 'other' });
        await callback(context, RunAgent, { echo: forged, sig: url.searchParams.get('sig') });
        assert.strictEqual(context.sendJson.callCount, 0);
        assert.strictEqual(context.response.firstCall.args[1], 403);
    });

    it('rejects a malformed or a wrong signature', async function() {

        const context = makeContext();
        const echo = JSON.stringify({ agent: 'main' });
        await callback(context, RunAgent, { echo, sig: '00' });
        assert.strictEqual(context.response.firstCall.args[1], 403);

        await callback(context, RunAgent, { echo, sig: 'zz'.repeat(32) });
        assert.strictEqual(context.sendJson.callCount, 0);
        assert.strictEqual(context.response.firstCall.args[1], 403);
    });
});
