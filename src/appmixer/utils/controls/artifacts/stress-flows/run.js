#!/usr/bin/env node
'use strict';

// Stress test of nested Each loops started by a webhook with a big payload. See README.md.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const DEFAULTS = {
    mode: 'bound-sequential', // bound-sequential | bound-parallel | legacy-sequential
    sizes: '10x20',           // items per level, outermost first; the number of levels is the nesting depth
    payload: 1000,            // webhook payload in KB (1000 bytes)
    'body-reads': 'webhook',  // webhook: the loop body reads a webhook variable (loads the big scope) | item
    runs: 1,                  // webhook calls at the same moment = overlapping runs of the flow
    timeout: 1200,            // seconds to wait for all runs
    json: '',                 // append the result to this file (one JSON per line)
    keep: false,              // leave the flows on the instance, stopped
    print: false              // print the flow and exit
};

function parseArgs(argv) {

    const options = { ...DEFAULTS };
    for (let i = 0; i < argv.length; i++) {
        const name = argv[i].replace(/^--/, '');
        if (!(name in DEFAULTS)) {
            throw new Error(`Unknown option ${argv[i]}. Options: ${Object.keys(DEFAULTS).map(o => `--${o}`).join(' ')}`);
        }
        if (typeof DEFAULTS[name] === 'boolean') {
            options[name] = true;
        } else {
            const value = argv[++i];
            options[name] = typeof DEFAULTS[name] === 'number' ? Number(value) : value;
        }
    }
    options.sizes = String(options.sizes).split('x').map(Number);
    if (!['bound-sequential', 'bound-parallel', 'legacy-sequential'].includes(options.mode) ||
        !['webhook', 'item'].includes(options['body-reads']) || options.sizes.some(n => !(n > 0))) {
        throw new Error('Invalid --mode, --body-reads or --sizes.');
    }
    return options;
}

// ---------------------------------------------------------------------------------------- API

const cliConfig = () => JSON.parse(fs.readFileSync(path.join(os.homedir(), '.config/configstore/appmixer.json')));
const API = (process.env.APPMIXER_URL || cliConfig()['appmixer-url'].default.url).replace(/\/$/, '');
const TOKEN = process.env.APPMIXER_TOKEN || cliConfig().token;

async function api(method, url, body) {

    for (let attempt = 1; ; attempt++) {
        const res = await fetch(API + url, {
            method,
            headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const text = await res.text();
        if (res.ok) {
            return text ? JSON.parse(text) : null;
        }
        if (attempt >= 6 || ![429, 502, 503, 504].includes(res.status)) {
            throw new Error(`${method} ${url}: HTTP ${res.status} ${text.slice(0, 500)}`);
        }
        await sleep(1000 * attempt);
    }
}

// ---------------------------------------------------------------------------------------- flow

/** One link's transform: `inputs` maps an input to a literal or to a { variable }. */
function transform(inputs) {

    const modifiers = {};
    const lambda = {};
    const use = (key, value) => {
        if (value && value.variable) {
            const id = randomUUID();
            modifiers[key] = { ...(modifiers[key] || {}), [id]: { variable: value.variable, functions: [] } };
            return `{{{${id}}}}`;
        }
        return value;
    };
    Object.entries(inputs).forEach(([key, value]) => {
        modifiers[key] = modifiers[key] || {};
        lambda[key] = value && value.ADD
            ? { ADD: value.ADD.map(row => ({ ...row, value: undefined, ...(('text' in row)
                ? { text: use(key, row.text) } : { value: use(key, row.value) }) })) }
            : use(key, value);
    });
    return { type: 'json2new', modifiers, lambda };
}

function buildFlow({ mode, sizes, 'body-reads': bodyReads }) {

    const bound = mode.startsWith('bound');
    const sequential = mode.endsWith('sequential');
    const flow = {};
    const add = (id, type, x, y, from, inputs, extra = {}) => {
        const [source, port] = from || [];
        flow[id] = {
            type: `appmixer.${type}`,
            x, y,
            source: from ? { in: { [source]: [port] } } : {},
            config: from ? { transform: { in: { [source]: { [port]: transform(inputs) } } } } : {},
            ...extra
        };
        return id;
    };
    const variable = (id, p) => ({ variable: `$.${id}.${p}` });

    const webhook = add(randomUUID(), 'utils.http.WebhookTrigger', 32, 32, null, null,
        { label: 'Big webhook', config: { properties: { immediateResponse: true } } });

    const eaches = [];
    let from = [webhook, 'request'];
    sizes.forEach((size, level) => {
        const list = level === 0
            ? variable(webhook, 'request.data.items')
            : variable(eaches[level - 1], 'item.value.items');
        const inputs = { list, sequential };
        if (sequential && !bound) {
            inputs.itemTimeout = 300;
        }
        eaches.push(add(randomUUID(), 'utils.controls.Each', 192 + level * 160, 32, from, inputs,
            { label: `Each L${level + 1}` }));
        from = [eaches[level], 'item'];
    });

    // The loop body. Reading a webhook variable makes the engine load the whole webhook scope from the
    // DB for every item, like the flow of appmixer-core#5695 does.
    const last = eaches[eaches.length - 1];
    const body = add(randomUUID(), 'utils.controls.SetVariable', 192 + sizes.length * 160, 32, from, {
        variables: { ADD: [
            { type: 'text', name: 'path', text: variable(last, 'item.value.path') },
            { type: 'text', name: 'run', text: bodyReads === 'webhook'
                ? variable(webhook, 'request.data.run')
                : variable(last, 'item.value.run') }
        ] }
    }, { label: 'Body' });
    from = [body, 'out'];

    // The loop ends, innermost first. What an inner loop reports is the entry of the item it ran for.
    let entry = variable(body, 'out.path');
    for (let level = sizes.length - 1; level >= 0; level--) {
        const inputs = { result: { ADD: [{ name: 'r', value: entry }] } };
        if (!bound) {
            inputs.correlationId = variable(eaches[level], 'item.correlationId');
            inputs.index = variable(eaches[level], 'item.index');
        }
        const end = add(randomUUID(), 'utils.controls.ContinueEach', 192 + (sizes.length * 2 - level) * 160, 32,
            from, inputs, { label: `Continue L${level + 1}`, ...(bound ? { loop: { eachId: eaches[level] } } : {}) });
        const [resultComponent, resultPort] = bound ? [end, 'out'] : [eaches[level], 'done'];
        entry = variable(resultComponent, `${resultPort}.result`);
        from = [resultComponent, resultPort];
    }

    const end = add(randomUUID(), 'utils.controls.SetVariable', 192 + (sizes.length * 2 + 1) * 160, 32, from, {
        variables: { ADD: [
            { type: 'text', name: 'run', text: variable(webhook, 'request.data.run') },
            { type: 'text', name: 'result', text: entry }
        ] }
    }, { label: 'After the loops' });

    return { flow, ids: { webhook, eaches, body, end } };
}

/** Canary: a small flow answering its webhook from the end of the flow - what other flows feel. */
function buildCanary() {

    const webhook = randomUUID();
    const response = randomUUID();
    return {
        webhook,
        flow: {
            [webhook]: { type: 'appmixer.utils.http.WebhookTrigger', x: 32, y: 32, source: {},
                config: { properties: { immediateResponse: false } } },
            [response]: { type: 'appmixer.utils.http.Response', x: 192, y: 32,
                source: { in: { [webhook]: ['request'] } },
                config: { transform: { in: { [webhook]: { request: transform({ body: 'ok', statusCode: 200 }) } } } } }
        }
    };
}

/** The webhook payload: nested lists of `sizes`, padded to `payload` KB, the padding in the innermost items. */
function buildPayload(run, { sizes, payload }) {

    const total = sizes.reduce((a, b) => a * b, 1);
    const build = (level, prefix, pad) => Array.from({ length: sizes[level] }, (_, i) => {
        const p = prefix ? `${prefix}.${i}` : `${i}`;
        return level === sizes.length - 1
            ? { path: p, run, pad }
            : { path: p, items: build(level + 1, p, pad) };
    });
    const bare = JSON.stringify({ run, items: build(0, '', '') }).length;
    const pad = 'x'.repeat(Math.max(0, Math.floor((payload * 1000 - bare) / total)));
    return JSON.stringify({ run, items: build(0, '', pad) });
}

// ---------------------------------------------------------------------------------------- measuring

const percentile = (values, p) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null;
};
const summary = values => ({
    n: values.length, p50: percentile(values, 0.5), p95: percentile(values, 0.95), max: percentile(values, 1)
});

async function stats() {

    const { collections } = await api('GET', '/system/stats');
    const names = ['messageScopes', 'continuityScopes', 'flowState', 'timeouts', 'loops', 'flowRuns', 'unprocessedMessages'];
    return Object.fromEntries(collections.filter(c => names.includes(c.collection))
        .map(c => [c.collection, { count: c.count, bytes: c.size }]));
}

/** All log records of a query, oldest first. */
async function logs(flowId, query) {

    const size = 1000;
    const hits = [];
    for (let from = 0; from < 10000; from += size) {
        const page = await api('GET', `/logs?${new URLSearchParams({ flowId, query, from, size, sort: 'gridTimestamp:asc' })}`);
        hits.push(...page.hits);
        if (page.hits.length < size) {
            break;
        }
    }
    return hits;
}

const timeOf = hit => new Date(hit.gridTimestamp).getTime();
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;

function flatten(result) {

    return Array.isArray(result)
        ? result.flatMap(entry => entry === null ? [null] : flatten(entry.r))
        : [result];
}

function expectedPaths(sizes) {

    return sizes.reduce((paths, n) => paths.flatMap(p =>
        Array.from({ length: n }, (_, i) => p === '' ? `${i}` : `${p}.${i}`)), ['']);
}

async function main() {

    const options = parseArgs(process.argv.slice(2));
    const { flow, ids } = buildFlow(options);
    if (options.print) {
        return console.log(JSON.stringify(flow, null, 4));
    }

    const total = options.sizes.reduce((a, b) => a * b, 1);
    const title = `${options.mode} ${options.sizes.join('x')} ${options.payload}KB runs=${options.runs} reads=${options['body-reads']}`;
    const created = [];
    let watching = true;
    const report = { title, startedAt: new Date().toISOString(), options, total };

    try {
        const canary = buildCanary();
        const { flowId } = await api('POST', '/flows', { name: `STRESS Each - ${title}`, flow });
        created.push(flowId);
        const { flowId: canaryId } = await api('POST', '/flows', { name: 'STRESS Each - canary', flow: canary.flow });
        created.push(canaryId);
        for (const id of created) {
            await api('POST', `/flows/${id}/coordinator`, { command: 'start' });
        }
        report.flowId = flowId;
        console.log(`# ${title}\nflow ${flowId}`);

        const ping = async () => {
            const start = Date.now();
            const res = await fetch(`${API}/flows/${canaryId}/components/${canary.webhook}`,
                { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            await res.text();
            return { ms: Date.now() - start, ok: res.ok };
        };
        const baseline = [];
        for (let i = 0; i < 10; i++) {
            baseline.push((await ping()).ms);
            await sleep(300);
        }

        report.statsBefore = await stats();
        const during = [];
        let canaryFailed = 0;
        let maxQueue = 0;
        const watcher = (async () => {
            while (watching) {
                try {
                    const { ms, ok } = await ping();
                    during.push(ms);
                    canaryFailed += ok ? 0 : 1;
                    const health = await api('GET', '/system/health');
                    maxQueue = Math.max(maxQueue, health.inputQueue?.messageCount || 0);
                } catch (err) {
                    canaryFailed++;
                }
                await sleep(2000);
            }
        })();

        const runs = Array.from({ length: options.runs }, (_, i) => `r${i}`);
        const start = Date.now();
        const accepted = await Promise.all(runs.map(async run => {
            const payload = buildPayload(run, options);
            const res = await fetch(`${API}/flows/${flowId}/components/${ids.webhook}`,
                { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload });
            const text = await res.text();
            if (!res.ok) {
                throw new Error(`webhook ${run}: HTTP ${res.status} ${text.slice(0, 300)}`);
            }
            return payload.length;
        }));
        report.payloadBytes = accepted[0];

        let ends = [];
        while (Date.now() - start < options.timeout * 1000) {
            await sleep(5000);
            ends = await logs(flowId, `componentId:"${ids.end}" AND portType:"in"`);
            if (ends.length >= runs.length) {
                break;
            }
        }
        report.finished = ends.length;
        report.wallMs = Date.now() - start;
        await sleep(8000); // late log records, and items that would run twice
        watching = false;
        await watcher;

        const bodies = await logs(flowId, `componentId:"${ids.body}" AND portType:"in"`);
        const errors = await logs(flowId, 'severity:"error"');
        report.statsAfter = await stats();
        report.sampleEnd = ends[0];
        report.sampleBody = bodies[0];
        report.bodies = bodies.length;
        report.errors = errors.length;
        const messages = errors.map(e => String(e.msg || e.message || e.err).slice(0, 300));
        report.errorSamples = [...new Set(messages)].slice(0, 5);
        report.canary = { baseline: summary(baseline), during: summary(during), failed: canaryFailed };
        report.maxQueue = maxQueue;
        report.bodyTimes = bodies.map(b => [b.correlationId, timeOf(b)]);
        report.endTimes = ends.map(timeOf);
        report.start = start;
        report.expected = expectedPaths(options.sizes).length;
        if (ends.length) {
            try {
                report.correct = ends.filter(e => {
                    const variables = parse(e.msg).variables?.ADD || [];
                    const value = variables.find(v => v.name === 'result');
                    const got = flatten(parse(value.text));
                    return JSON.stringify(got) === JSON.stringify(expectedPaths(options.sizes));
                }).length;
            } catch (err) {
                report.correct = `not checked: ${err.message}`;
            }
        }
    } finally {
        watching = false;
        for (const id of created) {
            await api('POST', `/flows/${id}/coordinator`, { command: 'stop' }).catch(err => console.error(err.message));
            if (!options.keep || id !== report.flowId) {
                await api('DELETE', `/flows/${id}`).catch(err => console.error(err.message));
            }
        }
    }

    if (options.json) {
        fs.appendFileSync(options.json, JSON.stringify(report) + '\n');
    }
    const detail = ['bodyTimes', 'statsBefore', 'statsAfter', 'sampleEnd', 'sampleBody', 'options'];
    console.log(JSON.stringify(report, (key, value) => detail.includes(key) ? undefined : value, 1));
}

main().catch(err => {
    console.error(err.message);
    process.exit(1);
});
