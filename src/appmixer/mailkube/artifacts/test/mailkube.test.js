'use strict';

const assert = require('assert');
const path = require('path');
const sinon = require('sinon');
const { createMockContext } = require('../../../../../test/utils');
const createFakeMailkubeApi = require('./fakeMailkubeApi');
const { httpError } = createFakeMailkubeApi;

const ROOT = path.join(__dirname, '../..');
const lib = require(path.join(ROOT, 'lib.js'));
const auth = require(path.join(ROOT, 'auth.js'));
const bundle = require(path.join(ROOT, 'bundle.json'));
const load = name => require(path.join(ROOT, 'core', name, name + '.js'));

const BASE = 'https://api.mailkube.com/mta/v1';

// A component context whose httpRequest is the fake Mailkube API.
const createContext = (input = {}, { config = {}, api = createFakeMailkubeApi() } = {}) => {

    const context = createMockContext({
        auth: { apiKey: 'mk_test' },
        config,
        httpRequest: api,
        messages: { in: { content: input } }
    });
    context.api = api;
    return context;
};

// auth.js callbacks get the key on the context itself and may have no CancelError.
const createAuthContext = ({ config, api = createFakeMailkubeApi() } = {}) => {

    const context = { apiKey: 'mk_test', httpRequest: api };
    if (config) {
        context.config = config;
    }
    context.api = api;
    return context;
};

const lastRequest = context => context.api.requests[context.api.requests.length - 1];
const header = (request, name) => Object.entries(request.headers)
    .filter(([key]) => key.toLowerCase() === name.toLowerCase())
    .map(([, value]) => value);

describe('appmixer.mailkube', function() {

    afterEach(() => sinon.restore());

    describe('auth.js', function() {

        it('validates the key with GET /api-keys/me', async function() {

            const context = createAuthContext();

            assert.strictEqual(await auth.definition.validate(context), true);

            const request = lastRequest(context);
            assert.strictEqual(request.method, 'GET');
            assert.strictEqual(request.url, `${BASE}/api-keys/me`);
            assert.deepStrictEqual(header(request, 'Authorization'), ['Bearer mk_test']);
            assert.deepStrictEqual(header(request, 'User-Agent'), [`appmixer-mailkube/${bundle.version}`]);
            assert.strictEqual(request.data, undefined);
        });

        it('names a refused key in plain words', async function() {

            const context = createAuthContext({ api: createFakeMailkubeApi({ apiKey: 'mk_other' }) });

            await assert.rejects(auth.definition.validate(context), {
                message: 'Mailkube rejected the API key (invalid_api_key). Check the key, that its sending domain is verified, and its source-IP allowlist.'
            });
        });

        it('keeps the message of any other error, so an outage is not a bad key', async function() {

            const context = createAuthContext();
            context.api.failNext(httpError(500, 'application_error', 'An unexpected error occurred.'));

            await assert.rejects(auth.definition.validate(context),
                /Mailkube API error \(500 application_error\): An unexpected error occurred\./);
        });

        it('names the account after the key and its sending domain', async function() {

            const context = createAuthContext();

            assert.deepStrictEqual(await auth.definition.requestProfileInfo(context), {
                account: 'Production (example.com)',
                keyId: 'mk_live_3f9a',
                domain: 'example.com'
            });
            assert.strictEqual(auth.definition.accountNameFromProfileInfo, 'account');
            assert.strictEqual(auth.type, 'apiKey');
        });
    });

    describe('User-Agent', function() {

        it('defaults to appmixer-mailkube/<bundle version>', function() {

            assert.strictEqual(lib.VERSION, bundle.version);
            assert.strictEqual(lib.DEFAULT_USER_AGENT, `appmixer-mailkube/${bundle.version}`);
            assert.strictEqual(lib.userAgent({ config: {} }), lib.DEFAULT_USER_AGENT);
            assert.strictEqual(lib.userAgent({}), lib.DEFAULT_USER_AGENT);
        });

        it('takes the userAgent service setting, trimmed', function() {

            assert.strictEqual(lib.userAgent({ config: { userAgent: '  acme-flows/2.0 ' } }), 'acme-flows/2.0');
        });

        it('ignores an empty, non-string or splittable setting', function() {

            for (const userAgent of ['', '   ', 42, 'acme\r\nX-Injected: 1', 'acme\nX: 1']) {
                assert.strictEqual(lib.userAgent({ config: { userAgent } }), lib.DEFAULT_USER_AGENT);
            }
        });

        it('sends the configured agent from auth.js, a component and Make API Call alike', async function() {

            const api = createFakeMailkubeApi({ userAgent: 'acme-flows/2.0' });
            const config = { userAgent: 'acme-flows/2.0' };

            await auth.definition.validate(createAuthContext({ config, api }));
            await load('MakeApiCall').receive(createContext({
                url: '/scheduled-emails',
                method: 'GET',
                headers: JSON.stringify({ 'User-Agent': 'Mozilla/5.0', 'user-agent': 'other/1.0' })
            }, { config, api }));

            assert.strictEqual(api.requests.length, 2);
            for (const request of api.requests) {
                assert.deepStrictEqual(header(request, 'User-Agent'), ['acme-flows/2.0']);
            }
        });
    });

    describe('lib.request', function() {

        it('joins the path under /mta/v1 and returns the response', async function() {

            const context = createContext();

            const response = await lib.request(context, { path: '/api-keys/me' });

            assert.strictEqual(response.status, 200);
            assert.strictEqual(response.data.object, 'api_key');
            assert.strictEqual(lastRequest(context).url, `${BASE}/api-keys/me`);
        });

        it('uses an absolute url as given', async function() {

            const context = createContext();

            await lib.request(context, { url: `${BASE}/scheduled-emails?status=scheduled` });

            assert.strictEqual(lastRequest(context).url, `${BASE}/scheduled-emails?status=scheduled`);
        });

        it('sends no body and no empty params on GET, and lifts the size caps with a body', async function() {

            const context = createContext();
            const httpRequest = sinon.stub().resolves({ status: 200, data: {} });
            context.httpRequest = httpRequest;

            await lib.request(context, { path: '/scheduled-emails', params: {} });
            await lib.request(context, { method: 'POST', path: '/emails', data: { subject: 'Hi' }, headers: { 'Idempotency-Key': 'k1' } });

            const get = httpRequest.firstCall.args[0];
            assert.strictEqual('data' in get, false);
            assert.strictEqual('params' in get, false);
            assert.strictEqual('maxBodyLength' in get, false);
            const post = httpRequest.secondCall.args[0];
            assert.deepStrictEqual(post.data, { subject: 'Hi' });
            assert.strictEqual(post.maxBodyLength, Infinity);
            assert.strictEqual(post.maxContentLength, Infinity);
            assert.strictEqual(post.headers['Idempotency-Key'], 'k1');
        });

        it('lets the auth headers win over a caller header', async function() {

            const context = createContext();

            await lib.request(context, { path: '/api-keys/me', headers: { 'Authorization': 'Bearer other', 'User-Agent': 'x' } });

            assert.deepStrictEqual(header(lastRequest(context), 'Authorization'), ['Bearer mk_test']);
            assert.deepStrictEqual(header(lastRequest(context), 'User-Agent'), [lib.DEFAULT_USER_AGENT]);
        });

        describe('on 429', function() {

            // createMockContext() calls sinon.restore(), so the clock is installed after it.
            let clock;
            const fakeTime = () => {
                clock = sinon.useFakeTimers({ toFake: ['setTimeout'] });
            };

            const throttled = retryAfter => httpError(429, 'rate_limit_exceeded', 'Rate limit exceeded.',
                retryAfter === undefined ? {} : { 'retry-after': retryAfter });

            it('waits out Retry-After, then retries', async function() {

                const context = createContext();
                context.api.failNext(throttled('2'));
                fakeTime();

                const pending = lib.request(context, { path: '/api-keys/me' });
                await clock.tickAsync(1999);
                assert.strictEqual(context.api.requests.length, 1);
                await clock.tickAsync(1);

                assert.strictEqual((await pending).status, 200);
                assert.strictEqual(context.api.requests.length, 2);
            });

            it('backs off 1, 2, 4 s without Retry-After and caps Retry-After at 30 s', async function() {

                const context = createContext();
                context.api.failNext(throttled());
                context.api.failNext(throttled('abc'));
                context.api.failNext(throttled('600'));
                fakeTime();

                const pending = lib.request(context, { path: '/api-keys/me' });
                await clock.tickAsync(1000);
                assert.strictEqual(context.api.requests.length, 2);
                await clock.tickAsync(2000);
                assert.strictEqual(context.api.requests.length, 3);
                await clock.tickAsync(29999);
                assert.strictEqual(context.api.requests.length, 3);
                await clock.tickAsync(1);

                assert.strictEqual((await pending).status, 200);
            });

            it('throws a plain error, which the engine retries, after the fourth 429', async function() {

                const context = createContext();
                for (let i = 0; i < 4; i++) {
                    context.api.failNext(throttled('1'));
                }
                fakeTime();

                const pending = assert.rejects(lib.request(context, { path: '/api-keys/me' }), error => {
                    assert(!(error instanceof context.CancelError));
                    assert.strictEqual(error.status, 429);
                    assert.match(error.message,
                        /^Mailkube API error \(429 rate_limit_exceeded\): Rate limit exceeded\. Request ID: req_/);
                    return true;
                });
                await clock.tickAsync(3000);
                await pending;
                assert.strictEqual(context.api.requests.length, 4);
            });
        });

        it('turns a client error into a CancelError with name, message and request ID', async function() {

            for (const [status, name] of [[422, 'validation_error'], [403, 'invalid_api_key'], [404, 'scheduled_email_not_found'], [409, 'invalid_idempotent_request']]) {
                const context = createContext();
                const error = httpError(status, name, 'Something is wrong.', { 'x-request-id': 'req_42' });
                context.api.failNext(error);

                await assert.rejects(lib.request(context, { path: '/api-keys/me' }), thrown => {
                    assert(thrown instanceof context.CancelError);
                    assert.strictEqual(thrown.message, `Mailkube API error (${status} ${name}): Something is wrong. Request ID: req_42.`);
                    assert.strictEqual(thrown.status, status);
                    assert.strictEqual(thrown.code, name);
                    return true;
                });
            }
        });

        it('leaves 409 concurrent_idempotent_requests and 5xx to the engine\'s retry', async function() {

            for (const [status, name] of [[409, 'concurrent_idempotent_requests'], [500, 'application_error'], [503, 'unavailable']]) {
                const context = createContext();
                context.api.failNext(httpError(status, name, 'Try again.'));

                await assert.rejects(lib.request(context, { path: '/api-keys/me' }), thrown => {
                    assert(!(thrown instanceof context.CancelError));
                    assert.match(thrown.message, new RegExp(`^Mailkube API error \\(${status} ${name}\\): Try again\\.`));
                    return true;
                });
            }
        });

        it('reads an error body that is text, a Buffer or empty', async function() {

            const cases = [
                [{ status: 502, data: '<html>Bad gateway</html>' }, 'Mailkube API error (502): <html>Bad gateway</html>'],
                [{ status: 400, headers: {}, data: Buffer.from('{"name":"missing_user_agent","message":"A User-Agent header is required."}') },
                    'Mailkube API error (400 missing_user_agent): A User-Agent header is required.'],
                [{ status: 400, headers: {}, data: { message: 'No name.' } }, 'Mailkube API error (400): No name.'],
                [{ status: 400, headers: {} }, 'Mailkube API error (400): Request failed with status code 400']
            ];
            for (const [response, message] of cases) {
                const context = createContext();
                const error = new Error(`Request failed with status code ${response.status}`);
                error.response = response;
                context.api.failNext(error);

                await assert.rejects(lib.request(context, { path: '/api-keys/me' }), { message });
            }
        });

        it('rethrows a network error as it is', async function() {

            const context = createContext();
            const error = new Error('socket hang up');
            context.api.failNext(error);

            await assert.rejects(lib.request(context, { path: '/api-keys/me' }), thrown => thrown === error);
        });

        it('throws a plain Error where the context has no CancelError', async function() {

            const context = createAuthContext();
            context.api.failNext(httpError(422, 'validation_error', 'Bad.'));

            await assert.rejects(lib.request(context, { path: '/api-keys/me' }), thrown => {
                assert.strictEqual(thrown.constructor, Error);
                assert.strictEqual(thrown.code, 'validation_error');
                return true;
            });
        });
    });

    describe('lib.resolveApiUrl', function() {

        const context = { CancelError: class CancelError extends Error {} };

        it('resolves a path under /mta/v1 and keeps an absolute URL on the API host', function() {

            assert.strictEqual(lib.resolveApiUrl(context, '/scheduled-emails'), `${BASE}/scheduled-emails`);
            assert.strictEqual(lib.resolveApiUrl(context, 'scheduled-emails?page=2'), `${BASE}/scheduled-emails?page=2`);
            assert.strictEqual(lib.resolveApiUrl(context, `${BASE}/api-keys/me`), `${BASE}/api-keys/me`);
        });

        it('refuses another host, a protocol-relative URL, credentials and an invalid URL', function() {

            assert.throws(() => lib.resolveApiUrl(context, 'https://example.com/x'), /must target https:\/\/api\.mailkube\.com, got https:\/\/example\.com/);
            assert.throws(() => lib.resolveApiUrl(context, 'http://api.mailkube.com/mta/v1/x'), /got http:\/\/api\.mailkube\.com/);
            assert.throws(() => lib.resolveApiUrl(context, '//example.com/x'), /must target/);
            assert.throws(() => lib.resolveApiUrl(context, 'https://user:pass@api.mailkube.com/mta/v1/x'), /must not contain credentials/);
            assert.throws(() => lib.resolveApiUrl(context, 'https://exa mple.com'), /is not a valid URL/);
        });
    });

    describe('lib.kvToObject and lib.parseJsonInput', function() {

        const context = { CancelError: class CancelError extends Error {} };

        it('reads the Designer\'s JSON string, an object, {key, value} rows and nothing', function() {

            assert.deepStrictEqual(lib.kvToObject(context, '{"a":"1","b":2}', 'Headers'), { a: '1', b: 2 });
            assert.deepStrictEqual(lib.kvToObject(context, { a: '1' }, 'Headers'), { a: '1' });
            assert.deepStrictEqual(lib.kvToObject(context, '[{"key":"a","value":"1"},null,{"key":"","value":"x"},{"value":"y"}]', 'Headers'), { a: '1' });
            assert.deepStrictEqual(lib.kvToObject(context, '  ', 'Headers'), {});
            assert.deepStrictEqual(lib.kvToObject(context, undefined, 'Headers'), {});
            assert.deepStrictEqual(lib.kvToObject(context, 'null', 'Headers'), {});
        });

        it('refuses a string that is not JSON', function() {

            assert.throws(() => lib.kvToObject(context, 'a=1', 'Tags'), {
                name: 'Error',
                message: 'Tags must be a JSON object of key-value pairs.'
            });
        });

        it('parses JSON, passes an object through and treats empty as nothing', function() {

            assert.deepStrictEqual(lib.parseJsonInput(context, '{"a":[1]}', 'Request Body'), { a: [1] });
            assert.deepStrictEqual(lib.parseJsonInput(context, { a: 1 }, 'Request Body'), { a: 1 });
            for (const value of [undefined, null, '']) {
                assert.strictEqual(lib.parseJsonInput(context, value, 'Request Body'), undefined);
            }
            assert.throws(() => lib.parseJsonInput(context, '{a', 'Request Body'), /Request Body must be valid JSON\./);
        });
    });

    describe('Make API Call', function() {

        const MakeApiCall = load('MakeApiCall');

        it('requires the path and the method before any request', async function() {

            const noUrl = createContext({ method: 'GET' });
            await assert.rejects(MakeApiCall.receive(noUrl), /API Endpoint Path is required!/);
            const noMethod = createContext({ url: '/scheduled-emails' });
            await assert.rejects(MakeApiCall.receive(noMethod), /HTTP Method is required!/);
            assert.strictEqual(noUrl.api.requests.length + noMethod.api.requests.length, 0);
        });

        it('sends the Designer\'s headers and query parameters with the account\'s key', async function() {

            const context = createContext({
                url: '/scheduled-emails',
                method: 'GET',
                parameters: JSON.stringify({ batch_id: 'b1' }),
                headers: JSON.stringify({ 'X-Trace': 't1', 'AUTHORIZATION': 'Bearer stolen', 'authorization': 'x' })
            });

            await MakeApiCall.receive(context);

            const request = lastRequest(context);
            assert.strictEqual(request.url, `${BASE}/scheduled-emails`);
            assert.deepStrictEqual(request.params, { batch_id: 'b1' });
            assert.deepStrictEqual(header(request, 'X-Trace'), ['t1']);
            assert.deepStrictEqual(header(request, 'Authorization'), ['Bearer mk_test']);
            const [output, port] = context.sendJson.firstCall.args;
            assert.strictEqual(port, 'out');
            assert.strictEqual(output.statusCode, 200);
            assert.strictEqual(output.headers['content-type'], 'application/json');
            assert.deepStrictEqual(output.body.pagination, { steps: {}, total_count: 0, current_page: 1 });
        });

        it('sends a JSON body', async function() {

            const context = createContext({
                url: `${BASE}/emails`,
                method: 'POST',
                body: '{"from":"a@example.com","to":["b@example.com"],"subject":"Hi","text":"Hi"}'
            });

            await MakeApiCall.receive(context);

            assert.strictEqual(lastRequest(context).data.subject, 'Hi');
            assert.strictEqual(context.sendJson.firstCall.args[0].statusCode, 200);
        });

        it('refuses another host and a body that is not JSON before any request', async function() {

            const foreign = createContext({ url: 'https://example.com/steal', method: 'GET' });
            await assert.rejects(MakeApiCall.receive(foreign), /must target https:\/\/api\.mailkube\.com/);
            const badBody = createContext({ url: '/emails', method: 'POST', body: '{nope' });
            await assert.rejects(MakeApiCall.receive(badBody), error => error instanceof badBody.CancelError);
            assert.strictEqual(foreign.api.requests.length + badBody.api.requests.length, 0);
        });

        it('passes an API error on as a CancelError', async function() {

            const context = createContext({ url: '/scheduled-emails/not-a-uuid', method: 'GET' });

            await assert.rejects(MakeApiCall.receive(context), error => {
                assert(error instanceof context.CancelError);
                assert.match(error.message, /^Mailkube API error \(404 scheduled_email_not_found\)/);
                return true;
            });
        });
    });

    describe('Get API Key', function() {

        it('passes GET /api-keys/me through', async function() {

            const context = createContext();

            await load('GetApiKey').receive(context);

            assert.strictEqual(lastRequest(context).url, `${BASE}/api-keys/me`);
            assert.deepStrictEqual(context.sendJson.firstCall.args, [createFakeMailkubeApi.API_KEY, 'out']);
        });
    });

    describe('quota.js', function() {

        it('follows the documented per-key limits', function() {

            const { rules } = require(path.join(ROOT, 'quota.js'));
            const limits = Object.fromEntries(rules.map(rule => [rule.resource, [rule.limit, rule.window]]));
            assert.deepStrictEqual(limits, { scheduled: [60, 60000], apiKey: [15, 60000] });
            for (const rule of rules) {
                assert.strictEqual(rule.throttling, 'window-sliding');
                assert.strictEqual(rule.scope, 'userId');
            }
        });
    });
});
