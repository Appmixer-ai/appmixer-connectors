import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, allowedCallbackUrl, renderTask, describe, parseOriginPattern } from '../src/config.js';

const SECRET = 'x'.repeat(32);

test('secret is required and long enough', () => {
    assert.throws(() => normalizeConfig({}), /secret/);
    assert.throws(() => normalizeConfig({ secret: 'short' }), /secret/);
    assert.equal(normalizeConfig({ secret: SECRET }).secret, SECRET);
});

test('default callback origins are the Appmixer cloud hosts', () => {
    const config = normalizeConfig({ secret: SECRET });
    assert.ok(allowedCallbackUrl(config, 'https://api.dev-automated-00001.appmixer.cloud/flows/f/components/c?echo=1'));
    assert.ok(allowedCallbackUrl(config, 'https://api.acme.appmixer.ai/flows/x'));
    assert.equal(allowedCallbackUrl(config, 'https://appmixer.cloud.evil.com/flows/x'), '');
    assert.equal(allowedCallbackUrl(config, 'https://evil.com/?h=api.appmixer.cloud'), '');
    assert.equal(allowedCallbackUrl(config, 'http://api.acme.appmixer.cloud/flows/x'), '');
    assert.equal(allowedCallbackUrl(config, 'https://user:pw@api.acme.appmixer.cloud/flows/x'), '');
    assert.equal(allowedCallbackUrl(config, 'https://api.acme.appmixer.cloud:8443/flows/x'), '');
    assert.equal(allowedCallbackUrl(config, 'not a url'), '');
});

test('the bare domain does not match a wildcard', () => {
    const config = normalizeConfig({ secret: SECRET, callbackOrigins: ['https://*.example.com'] });
    assert.equal(allowedCallbackUrl(config, 'https://example.com/x'), '');
    assert.ok(allowedCallbackUrl(config, 'https://a.b.example.com/x'));
});

test('http only for loopback, exact port', () => {
    assert.throws(() => parseOriginPattern('http://example.com'), /https/);
    assert.throws(() => parseOriginPattern('http://*.localhost'), /https/);
    assert.throws(() => parseOriginPattern('https://*.com'), /too broad/);
    const config = normalizeConfig({ secret: SECRET, callbackOrigins: ['http://127.0.0.1:9123'] });
    assert.ok(allowedCallbackUrl(config, 'http://127.0.0.1:9123/cb'));
    assert.equal(allowedCallbackUrl(config, 'http://127.0.0.1:9124/cb'), '');
    assert.equal(allowedCallbackUrl(config, 'http://127.0.0.1/cb'), '');
});

const TASKS = {
    'vero-testing': {
        agent: 'vero',
        description: 'Testing stage',
        message: 'Run ./start.sh {{pr}} {{item}} {{jobId}} {{reportToken}}',
        params: {
            pr: { pattern: '\\d{1,7}', description: 'PR number' },
            item: { pattern: 'PVTI_[A-Za-z0-9_-]{5,80}' },
            note: { required: false }
        },
        result: 'report',
        timeoutSeconds: 3600
    }
};

test('tasks: template rendering with checked parameters', () => {
    const config = normalizeConfig({ secret: SECRET, tasks: TASKS });
    const task = config.tasks['vero-testing'];
    const builtins = { jobId: 'J1', reportToken: 'T1' };
    assert.deepEqual(renderTask(task, { pr: '42', item: 'PVTI_abcdef' }, builtins), { message: 'Run ./start.sh 42 PVTI_abcdef J1 T1', sessionKey: '' });
    assert.match(renderTask(task, { pr: '42; rm -rf /', item: 'PVTI_abcdef' }, builtins).error, /pr does not match/);
    // anchored even though the owner wrote no ^ $
    assert.match(renderTask(task, { pr: '1\n2', item: 'PVTI_abcdef' }, builtins).error, /pr does not match/);
    assert.match(renderTask(task, { item: 'PVTI_abcdef' }, builtins).error, /pr is required/);
    assert.match(renderTask(task, { pr: '1', item: 'PVTI_abcdef', extra: 'x' }, builtins).error, /unknown parameter/);
    assert.match(renderTask(task, { pr: '1', item: 'PVTI_abcdef', note: 'a\u0007b' }, builtins).error, /note does not match/);
});

test('tasks: config errors are loud', () => {
    assert.throws(() => normalizeConfig({ secret: SECRET, tasks: { t: { agent: 'a', message: 'x {{missing}}' } } }), /missing/);
    assert.throws(() => normalizeConfig({ secret: SECRET, tasks: { t: { agent: 'a', message: 'x', params: { jobId: {} } } } }), /jobId/);
    assert.throws(() => normalizeConfig({ secret: SECRET, tasks: { t: { agent: 'a', message: 'x', params: { p: { pattern: '(' } } } } }), /regular expression/);
    assert.throws(() => normalizeConfig({ secret: SECRET, tasks: { t: { agent: 'a', message: 'x', result: 'later' } } }), /result/);
    assert.throws(() => normalizeConfig({ secret: SECRET, tasks: { t: { agent: 'a b', message: 'x' } } }), /agent/);
    assert.throws(() => normalizeConfig({ secret: SECRET, agents: ['ok', 'not ok'] }), /agents/);
});

test('describe lists agents and tasks without the template or secret', () => {
    const info = describe(normalizeConfig({ secret: SECRET, agents: ['main'], tasks: TASKS }));
    assert.deepEqual(info.agents, ['main']);
    assert.equal(info.tasks[0].name, 'vero-testing');
    assert.equal(info.tasks[0].result, 'report');
    assert.deepEqual(info.tasks[0].params.map(p => p.name), ['pr', 'item', 'note']);
    assert.ok(!JSON.stringify(info).includes(SECRET));
    assert.ok(!JSON.stringify(info).includes('start.sh'));
});
