import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { normalizeConfig } from '../src/config.js';
import { JobStore } from '../src/jobs.js';
import { FlowBridge } from '../src/service.js';
import { createHandler, BASE_PATH } from '../src/http.js';

const SECRET = 's'.repeat(32);
const CALLBACK = 'https://api.acme.appmixer.cloud/flows/f1/components/c1?echo=%7B%7D&sig=abc';
const quiet = { info() {}, warn() {}, error() {} };

function setup({ waits = [], finalText = 'the answer', startError, config = {}, post, replyMs } = {}) {
    const calls = { start: [], posts: [] };
    const runtime = {
        sessionKeyFor: (agent, scope) => `agent:${agent}:flow-bridge:${scope}`,
        async startRun(params) {
            calls.start.push(params);
            if (startError) throw startError;
            return { runId: `run-${calls.start.length}`, sessionKey: params.sessionKey };
        },
        async waitForRun() {
            return waits.length ? waits.shift() : { status: 'pending' };
        },
        async finalText({ outcome }) {
            return outcome && outcome.terminalReply ? outcome.terminalReply.text : finalText;
        }
    };
    const saved = new Map();
    const store = new JobStore({ logger: quiet, backend: { set: async (id, job) => saved.set(id, job), delete: async id => saved.delete(id) } });
    const service = new FlowBridge({
        config: normalizeConfig({
            secret: SECRET,
            agents: ['main'],
            tasks: {
                testing: {
                    agent: 'vero',
                    message: 'Test PR {{pr}}, report {{jobId}} with {{reportToken}}',
                    params: { pr: { pattern: '\\d{1,7}' } },
                    result: 'report',
                    timeoutSeconds: 3600
                },
                summarize: { agent: 'main', message: 'Summarize ticket {{ticket}}', params: { ticket: { pattern: '\\d+' } } }
            },
            ...config
        }),
        runtime,
        store,
        logger: quiet,
        version: '0.1.0',
        replyMs,
        postCallback: async (url, body) => {
            calls.posts.push({ url, body });
            return post ? post(url, body) : { ok: true, status: 200, attempts: 1 };
        }
    });
    return { service, calls, store, saved };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('a message job posts the final answer once', async () => {
    const { service, calls, saved, store } = setup({ waits: [{ status: 'pending' }, { status: 'ok', terminalReply: { disposition: 'visible', text: '42' } }] });
    const response = await service.run({ agent: 'main', message: 'What is 6*7?', callbackUrl: CALLBACK });
    assert.equal(response.status, 202);
    assert.equal(response.body.runId, 'run-1');
    assert.match(response.body.sessionKey, /^agent:main:flow-bridge:job:/);
    assert.equal(calls.start[0].sessionKey, response.body.sessionKey);
    await settle();
    assert.equal(calls.posts.length, 1);
    assert.deepEqual(calls.posts[0].body, {
        final: true, jobId: response.body.jobId, runId: 'run-1', agent: 'main', task: '',
        status: 'ok', output: '42', result: null, error: ''
    });
    assert.equal(calls.posts[0].url, CALLBACK);
    await store.flush();
    assert.equal(saved.get(response.body.jobId).callback, 'delivered');
});

test('requests the owner did not allow are refused before anything runs', async () => {
    const { service, calls } = setup();
    assert.equal((await service.run({ agent: 'main', message: 'x' })).status, 400);
    assert.equal((await service.run({ agent: 'main', message: 'x', callbackUrl: 'https://evil.example.com/cb' })).status, 403);
    assert.equal((await service.run({ agent: 'vero', message: 'x', callbackUrl: CALLBACK })).status, 403);
    assert.equal((await service.run({ agent: 'main', message: ' ', callbackUrl: CALLBACK })).status, 400);
    assert.equal((await service.run({ agent: 'main', message: 'x', model: 'openai/gpt', callbackUrl: CALLBACK })).status, 400);
    assert.equal((await service.run({ agent: 'main', message: 'x', sessionKey: 'a b', callbackUrl: CALLBACK })).status, 400);
    assert.equal((await service.run({ agent: 'main', message: 'x', timeoutSeconds: 0.5, callbackUrl: CALLBACK })).status, 400);
    assert.equal((await service.run({ task: 'nope', callbackUrl: CALLBACK })).status, 404);
    assert.equal((await service.run({ task: 'summarize', params: { ticket: '1; rm' }, callbackUrl: CALLBACK })).status, 400);
    assert.equal(calls.start.length, 0);
});

test('a session key continues one conversation', async () => {
    const { service, calls } = setup();
    await service.run({ agent: 'main', message: 'hi', sessionKey: 'crm-42', callbackUrl: CALLBACK });
    assert.equal(calls.start[0].sessionKey, 'agent:main:flow-bridge:s:crm-42');
    service.close();
});

test('idempotency key returns the same job', async () => {
    const { service, calls } = setup();
    const first = await service.run({ agent: 'main', message: 'hi', idempotencyKey: 'k1', callbackUrl: CALLBACK });
    const second = await service.run({ agent: 'main', message: 'hi', idempotencyKey: 'k1', callbackUrl: CALLBACK });
    assert.equal(second.status, 200);
    assert.equal(second.body.jobId, first.body.jobId);
    assert.equal(calls.start.length, 1);
    service.close();
});

test('a run that fails to start answers 502 and posts nothing', async () => {
    const { service, calls } = setup({ startError: new Error('missing scope: operator.write') });
    const response = await service.run({ agent: 'main', message: 'hi', callbackUrl: CALLBACK });
    assert.equal(response.status, 502);
    assert.match(response.body.error, /operator.write/);
    await settle();
    assert.equal(calls.posts.length, 0);
});

test('a failed run ends the job with status error', async () => {
    const { service, calls } = setup({ waits: [{ status: 'error', error: 'model overloaded' }] });
    await service.run({ agent: 'main', message: 'hi', callbackUrl: CALLBACK });
    await settle();
    assert.equal(calls.posts[0].body.status, 'error');
    assert.equal(calls.posts[0].body.error, 'model overloaded');
});

test('a job past its deadline ends with status timeout', async () => {
    let now = 1000000;
    const { service, calls } = setup();
    service.now = () => now;
    await service.run({ agent: 'main', message: 'hi', timeoutSeconds: 5, callbackUrl: CALLBACK });
    now += 6000;
    await settle();
    assert.equal(calls.posts.length, 1);
    assert.equal(calls.posts[0].body.status, 'timeout');
});

test('a report task waits for /report, with the per-job token from the template', async () => {
    const { service, calls } = setup({ waits: [{ status: 'ok' }] });
    const started = await service.run({ task: 'testing', params: { pr: '1636' }, callbackUrl: CALLBACK });
    assert.equal(started.status, 202);
    const { jobId } = started.body;
    const token = service.reportToken(jobId);
    assert.equal(calls.start[0].message, `Test PR 1636, report ${jobId} with ${token}`);
    await settle();
    assert.equal(calls.posts.length, 0, 'the agent turn ending is not the result');

    assert.equal((await service.report({ jobId, token: 'wrong', status: 'ok' }, '')).status, 401);
    const progress = await service.report({ jobId, token, final: false, message: 'running', data: { step: 1 } }, '');
    assert.equal(progress.status, 200);
    assert.deepEqual(calls.posts[0].body, { final: false, jobId, runId: 'run-1', message: 'running', data: { step: 1 } });

    const done = await service.report({ jobId, token, status: 'ok', result: { status: 'passed' }, output: 'E2E 4/4' }, '');
    assert.equal(done.status, 200);
    assert.equal(calls.posts[1].body.final, true);
    assert.deepEqual(calls.posts[1].body.result, { status: 'passed' });
    assert.equal((await service.report({ jobId, token, status: 'ok' }, '')).status, 409);
    // the plugin secret works for any job
    assert.equal((await service.report({ jobId: 'nope' }, SECRET)).status, 404);
    service.close();
});

test('a task session key template keeps one session per value', async () => {
    const tasks = {
        build: {
            agent: 'vero',
            message: 'Build issue {{issue}} of {{repo}}',
            sessionKey: 'gh:{{repo}}:issue:{{issue}}',
            params: { repo: { pattern: '[A-Za-z0-9_.-]{1,100}' }, issue: { pattern: '\\d{1,7}' } },
            result: 'report'
        },
        loose: { agent: 'vero', message: 'Note {{text}}', sessionKey: 'note:{{text}}', params: { text: {} } }
    };
    const { service, calls } = setup({ config: { tasks }, waits: [{ status: 'ok' }, { status: 'ok' }] });
    const first = await service.run({ task: 'build', params: { repo: 'appmixer-components', issue: '3251' }, callbackUrl: CALLBACK });
    const second = await service.run({ task: 'build', params: { repo: 'appmixer-components', issue: '3251' }, callbackUrl: CALLBACK });
    assert.equal(first.status, 202);
    assert.equal(first.body.sessionKey, 'agent:vero:flow-bridge:s:gh:appmixer-components:issue:3251');
    assert.equal(second.body.sessionKey, first.body.sessionKey);
    assert.notEqual(second.body.jobId, first.body.jobId);
    // A value the key cannot hold is refused before the agent runs
    const bad = await service.run({ task: 'loose', params: { text: 'two words' }, callbackUrl: CALLBACK });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /session key/);
    assert.equal(calls.start.length, 2);
    // A template may use only the task's parameters
    const jobKey = { t: { agent: 'vero', message: 'x', sessionKey: 'k:{{jobId}}' } };
    assert.throws(() => normalizeConfig({ secret: SECRET, tasks: jobKey }), /sessionKey uses \{\{jobId\}\}/);
});

test('/report answers before a slow callback has been delivered', async () => {
    let release;
    const slow = new Promise(resolve => { release = resolve; });
    const { service, calls, store } = setup({ waits: [{ status: 'ok' }], post: () => slow, replyMs: 30 });
    const started = await service.run({ task: 'testing', params: { pr: '7' }, callbackUrl: CALLBACK });
    const jobId = started.body.jobId;
    const token = calls.start[0].message.split(' with ')[1];
    await settle(); // the run ended: the job waits for its report
    const progress = await service.report({ jobId, token, final: false, message: 'half' });
    assert.equal(progress.status, 200);
    assert.equal(progress.body.delivered, 'sending');
    const done = await service.report({ jobId, token, status: 'ok', result: { stage: 'Testing' } });
    assert.equal(done.status, 200);
    assert.equal(done.body.callback, 'sending');
    // Finished before its callback went out: a second report cannot overwrite it
    assert.equal((await service.report({ jobId, token, status: 'error' })).status, 409);
    release({ ok: true, status: 200, attempts: 1 });
    await settle();
    await store.flush();
    assert.equal(store.get(jobId).callback, 'delivered');
    assert.deepEqual(calls.posts.at(-1).body.result, { stage: 'Testing' });
});

test('tools report progress and set the structured result of their own job only', async () => {
    let release;
    const { service, calls } = setup();
    service.runtime.waitForRun = () => new Promise(resolve => { release = resolve; });
    const started = await service.run({ agent: 'main', message: 'hi', callbackUrl: CALLBACK });
    const key = started.body.sessionKey;
    assert.deepEqual(await service.toolProgress('agent:main:other', 'x'), { ok: false, error: 'this run was not started by a flow' });
    assert.deepEqual(await service.toolProgress(key, 'halfway', { n: 1 }), { ok: true });
    assert.deepEqual(service.toolResult(key, { answer: 42 }), { ok: true });
    release({ status: 'ok', terminalReply: { disposition: 'visible', text: 'done' } });
    await settle();
    assert.equal(calls.posts[0].body.final, false);
    assert.equal(calls.posts[0].body.message, 'halfway');
    assert.deepEqual(calls.posts[1].body.result, { answer: 42 });
    assert.equal(calls.posts[1].body.output, 'done');
});

test('after a restart unfinished jobs are followed again or reported', async () => {
    const { service, calls, store } = setup({ waits: [{ status: 'error', error: 'run not found' }] });
    const base = { agent: 'main', task: '', mode: 'reply', callbackUrl: CALLBACK, createdAt: Date.now(), deadline: Date.now() + 60000 };
    store.load([
        { ...base, jobId: 'a', state: 'starting', runId: '' },
        { ...base, jobId: 'b', state: 'running', runId: 'run-b', sessionKey: 'agent:main:flow-bridge:job:b' },
        { ...base, jobId: 'c', state: 'finished', finishedAt: Date.now(), runId: 'run-c' }
    ]);
    service.resume();
    await settle();
    const byJob = Object.fromEntries(calls.posts.map(post => [post.body.jobId, post.body]));
    assert.equal(byJob.a.status, 'error');
    assert.match(byJob.a.error, /restarted before the run started/);
    assert.equal(byJob.b.status, 'error');
    assert.equal(byJob.c, undefined);
});

test('HTTP: secret, routes, body limits', async () => {
    const { service } = setup({ waits: [{ status: 'ok' }] });
    const handler = createHandler(service, quiet);
    const server = http.createServer((req, res) => {
        if (!req.url.startsWith(BASE_PATH)) {
            res.statusCode = 404;
            return res.end();
        }
        return handler(req, res);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}${BASE_PATH}`;
    const auth = { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' };
    try {
        assert.equal((await fetch(`${base}/info`)).status, 401);
        assert.equal((await fetch(`${base}/info`, { headers: { authorization: 'Bearer nope' } })).status, 401);
        const info = await (await fetch(`${base}/info`, { headers: auth })).json();
        assert.equal(info.plugin, 'flow-bridge');
        assert.deepEqual(info.agents, ['main']);
        assert.deepEqual(info.tasks.map(task => task.name), ['testing', 'summarize']);

        assert.equal((await fetch(`${base}/run`, { method: 'POST', headers: auth, body: 'not json' })).status, 400);
        const big = JSON.stringify({ big: 'x'.repeat(300 * 1024) });
        assert.equal((await fetch(`${base}/run`, { method: 'POST', headers: auth, body: big })).status, 413);
        const body = JSON.stringify({ agent: 'main', message: 'hi', callbackUrl: CALLBACK });
        const run = await fetch(`${base}/run`, { method: 'POST', headers: auth, body });
        assert.equal(run.status, 202);
        const { jobId } = await run.json();
        await settle();
        const job = await (await fetch(`${base}/jobs/${jobId}`, { headers: auth })).json();
        assert.equal(job.job.state, 'finished');
        assert.ok(!JSON.stringify(job).includes('sig=abc'), 'the callback URL never leaves the plugin');
        assert.equal((await fetch(`${base}/jobs/${jobId}`)).status, 401);
        assert.equal((await fetch(`${base}/report`, { method: 'POST', body: JSON.stringify({ jobId, token: 'x' }) })).status, 401);
        assert.equal((await fetch(`${base}/nope`, { headers: auth })).status, 404);
    } finally {
        server.close();
        service.close();
    }
});
