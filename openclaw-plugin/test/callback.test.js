import test from 'node:test';
import assert from 'node:assert/strict';
import { postCallback } from '../src/callback.js';

const noSleep = () => Promise.resolve();

function fakeFetch(statuses) {
    const calls = [];
    const impl = async (url, init) => {
        calls.push({ url, init });
        const next = statuses.shift();
        if (next instanceof Error) throw next;
        return { ok: next >= 200 && next < 300, status: next };
    };
    return { impl, calls };
}

test('posts JSON once on success', async () => {
    const { impl, calls } = fakeFetch([200]);
    const result = await postCallback('https://a.appmixer.cloud/cb', { final: true }, { fetchImpl: impl, sleep: noSleep });
    assert.deepEqual(result, { ok: true, status: 200, attempts: 1 });
    assert.equal(calls[0].init.body, '{"final":true}');
    assert.equal(calls[0].init.redirect, 'error');
});

test('retries 5xx, 429 and network errors, then succeeds', async () => {
    const { impl, calls } = fakeFetch([502, 429, new Error('ECONNRESET'), 200]);
    const result = await postCallback('https://a/cb', {}, { fetchImpl: impl, sleep: noSleep, delays: [1, 1, 1, 1] });
    assert.equal(result.ok, true);
    assert.equal(calls.length, 4);
});

test('a 403 from the component is final', async () => {
    const { impl, calls } = fakeFetch([403, 200]);
    const result = await postCallback('https://a/cb', {}, { fetchImpl: impl, sleep: noSleep });
    assert.deepEqual(result, { ok: false, status: 403, attempts: 1, error: 'HTTP 403' });
    assert.equal(calls.length, 1);
});

test('gives up after the last delay', async () => {
    const { impl, calls } = fakeFetch([500, 500, 500]);
    const result = await postCallback('https://a/cb', {}, { fetchImpl: impl, sleep: noSleep, delays: [1, 1] });
    assert.equal(result.ok, false);
    assert.equal(calls.length, 3);
});
