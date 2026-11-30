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

// Schedules emails straight on the fake API, `days` ahead each, and returns their IDs.
const schedule = async (api, days, batchId) => {

    const ids = [];
    for (const day of days) {
        const { data } = await api({
            method: 'POST',
            url: `${BASE}/emails`,
            headers: { 'Authorization': 'Bearer mk_test', 'User-Agent': 'seed/1.0' },
            data: {
                from: 'hello@example.com',
                to: ['user@example.com'],
                subject: `Day ${day}`,
                scheduled_at: new Date(Date.now() + day * 86400000).toISOString(),
                batch_id: batchId
            }
        });
        ids.push(data.id);
    }
    return ids;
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

    describe('lib Send Email helpers', function() {

        const context = { CancelError: class CancelError extends Error {} };

        it('splits addresses on commas and line breaks outside double quotes', function() {

            assert.deepStrictEqual(lib.addressList('a@example.com, b@example.com\nc@example.com\r\n'),
                ['a@example.com', 'b@example.com', 'c@example.com']);
            assert.deepStrictEqual(lib.addressList('Jane Doe <jane@example.com>, "Doe, John" <john@example.com>'),
                ['Jane Doe <jane@example.com>', '"Doe, John" <john@example.com>']);
            assert.deepStrictEqual(lib.addressList('"A \\"B, C\\"" <a@example.com>,x@example.com'),
                ['"A \\"B, C\\"" <a@example.com>', 'x@example.com']);
            assert.deepStrictEqual(lib.addressList('"trailing \\'), ['"trailing \\']);
            assert.deepStrictEqual(lib.addressList([' a@example.com ', '', 'b@example.com']), ['a@example.com', 'b@example.com']);
            assert.deepStrictEqual(lib.addressList(' , '), []);
            assert.deepStrictEqual(lib.addressList(undefined), []);
        });

        it('normalizes a date-time to UTC and refuses an invalid one', function() {

            assert.strictEqual(lib.isoInstant(context, '2026-12-14T10:00:00+01:00', 'Schedule At'), '2026-12-14T09:00:00.000Z');
            assert.strictEqual(lib.isoInstant(context, '2026-12-14T09:00:00Z', 'Schedule At'), '2026-12-14T09:00:00.000Z');
            assert.strictEqual(lib.isoInstant(context, Date.UTC(2026, 11, 14, 9), 'Schedule At'), '2026-12-14T09:00:00.000Z');
            assert.throws(() => lib.isoInstant(context, 'next week', 'Schedule At'),
                { message: 'Schedule At must be a valid date and time.' });
        });

        it('drops empty values only', function() {

            assert.deepStrictEqual(lib.compact({ a: undefined, b: null, c: '', d: [], e: {}, f: 0, g: false, h: ['x'], i: { k: 1 }, j: 'v' }),
                { f: 0, g: false, h: ['x'], i: { k: 1 }, j: 'v' });
        });

        describe('attachmentList', function() {

            const files = {
                f1: { info: { filename: 'report.pdf', contentType: 'application/pdf', length: 4 }, content: Buffer.from([0x25, 0x50, 0xff, 0x00]) },
                f2: { info: { filename: 'notes', length: 2 }, content: Buffer.from('hi') }
            };
            const fileContext = (overrides = {}) => createMockContext({
                getFileInfo: sinon.stub().callsFake(async fileId => files[fileId].info),
                loadFile: sinon.stub().callsFake(async fileId => files[fileId].content),
                ...overrides
            });

            it('reads each picked file into base64, with its content type when known', async function() {

                const ctx = fileContext();

                const result = await lib.attachmentList(ctx, { ADD: [{ fileId: 'f1' }, {}, null, { fileId: 'f2' }] });

                assert.deepStrictEqual(result, [
                    { filename: 'report.pdf', content: Buffer.from([0x25, 0x50, 0xff, 0x00]).toString('base64'), content_type: 'application/pdf' },
                    { filename: 'notes', content: 'aGk=' }
                ]);
                assert.strictEqual(Buffer.from(result[0].content, 'base64').equals(files.f1.content), true);
            });

            it('returns nothing without files', async function() {

                const ctx = fileContext();

                for (const value of [undefined, '', {}, { ADD: [] }, { ADD: [{ fileId: '' }] }]) {
                    assert.strictEqual(await lib.attachmentList(ctx, value), undefined);
                }
                assert.strictEqual(ctx.getFileInfo.callCount, 0);
            });

            it('refuses files over 25 MB in total before loading any', async function() {

                const ctx = fileContext({
                    getFileInfo: sinon.stub().resolves({ filename: 'big.bin', length: 13 * 1024 * 1024 })
                });

                await assert.rejects(lib.attachmentList(ctx, { ADD: [{ fileId: 'a' }, { fileId: 'b' }] }), error => {
                    assert(error instanceof ctx.CancelError);
                    assert.strictEqual(error.message, 'The attachments total 27262976 bytes. Mailkube accepts messages up to 25 MB, attachments included.');
                    return true;
                });
                assert.strictEqual(ctx.loadFile.callCount, 0);
            });

            it('counts a file without a length as empty', async function() {

                const ctx = fileContext({ getFileInfo: sinon.stub().resolves({ filename: 'x.txt' }) });
                ctx.loadFile = sinon.stub().resolves(Buffer.from('x'));

                assert.deepStrictEqual(await lib.attachmentList(ctx, { ADD: [{ fileId: 'x' }] }), [{ filename: 'x.txt', content: 'eA==' }]);
            });

            it('passes a file read failure on', async function() {

                const ctx = fileContext({ loadFile: sinon.stub().rejects(new Error('File not found')) });

                await assert.rejects(lib.attachmentList(ctx, { ADD: [{ fileId: 'f1' }] }), /File not found/);
            });
        });
    });

    describe('Send Email', function() {

        const SendEmail = load('SendEmail');
        const minimal = { from: 'Acme <hello@example.com>', to: 'user@example.com', subject: 'Welcome', html: '<p>Hi</p>' };

        it('asserts each required input before any request', async function() {

            const cases = [
                [{ ...minimal, from: '' }, 'From is required!'],
                [{ ...minimal, to: ' , ' }, 'To is required!'],
                [{ ...minimal, subject: undefined }, 'Subject is required!'],
                [{ ...minimal, html: '' }, 'HTML Body, Text Body or Template ID is required!']
            ];
            for (const [input, message] of cases) {
                const context = createContext(input);
                await assert.rejects(SendEmail.receive(context),
                    error => error instanceof context.CancelError && error.message === message);
                assert.strictEqual(context.api.requests.length, 0);
            }
        });

        it('sends an immediate email and omits empty optionals', async function() {

            const context = createContext({
                ...minimal, text: '', cc: '', bcc: undefined, replyTo: ' ', headers: '', tags: '{}', variables: '',
                templateVersion: null, topic: '', attachments: { ADD: [] }, scheduledAt: '', batchId: '', idempotencyKey: ''
            });

            await SendEmail.receive(context);

            const request = lastRequest(context);
            assert.strictEqual(request.method, 'POST');
            assert.strictEqual(request.url, `${BASE}/emails`);
            assert.deepStrictEqual(request.data, {
                from: 'Acme <hello@example.com>', to: ['user@example.com'], subject: 'Welcome', html: '<p>Hi</p>'
            });
            assert.deepStrictEqual(header(request, 'Idempotency-Key'), []);
            const [output, port] = context.sendJson.firstCall.args;
            assert.strictEqual(port, 'out');
            assert.deepStrictEqual(Object.keys(output), ['id', 'message_id']);
            assert.strictEqual(output.message_id, `<${output.id}@msg.mailkube.com>`);
        });

        it('maps every input to the API\'s names', async function() {

            const context = createContext({
                from: 'hello@example.com',
                to: 'a@example.com, "Doe, Jane" <jane@example.com>',
                subject: 'Your order',
                templateId: '6b1f4c2e-8d3a-4f5b-9c7e-1a2b3c4d5e6f',
                templateVersion: 3,
                variables: JSON.stringify({ name: 'Jane', total: 42, items: ['a'] }),
                cc: 'c@example.com\nd@example.com',
                bcc: ['e@example.com'],
                replyTo: 'support@example.com',
                headers: JSON.stringify({ 'X-Order': 1001 }),
                tags: JSON.stringify({ campaign: 'december', wave: 2 }),
                topic: 'orders',
                scheduledAt: '2026-12-14T10:00:00+01:00',
                batchId: 'orders-12',
                idempotencyKey: 'order-1001'
            });

            await SendEmail.receive(context);

            const request = lastRequest(context);
            assert.deepStrictEqual(request.data, {
                from: 'hello@example.com',
                to: ['a@example.com', '"Doe, Jane" <jane@example.com>'],
                subject: 'Your order',
                cc: ['c@example.com', 'd@example.com'],
                bcc: ['e@example.com'],
                reply_to: ['support@example.com'],
                headers: { 'X-Order': '1001' },
                tags: [{ name: 'campaign', value: 'december' }, { name: 'wave', value: '2' }],
                template_id: '6b1f4c2e-8d3a-4f5b-9c7e-1a2b3c4d5e6f',
                template_version: '3',
                variables: { name: 'Jane', total: '42', items: '["a"]' },
                topic: 'orders',
                scheduled_at: '2026-12-14T09:00:00.000Z',
                batch_id: 'orders-12'
            });
            assert.deepStrictEqual(header(request, 'Idempotency-Key'), ['order-1001']);
            const [output] = context.sendJson.firstCall.args;
            assert.deepStrictEqual(output, {
                id: output.id,
                message_id: output.message_id,
                object: 'scheduled_email',
                status: 'scheduled',
                scheduled_at: '2026-12-14T09:00:00.000Z',
                batch_id: 'orders-12'
            });
        });

        it('sends the picked files as attachments', async function() {

            const context = createContext({
                ...minimal,
                attachments: { ADD: [{ fileId: 'invoice' }] }
            });
            context.getFileInfo = sinon.stub().resolves({ filename: 'INV-1.pdf', contentType: 'application/pdf', length: 9 });
            context.loadFile = sinon.stub().resolves(Buffer.from('%PDF-1.7\n'));

            await SendEmail.receive(context);

            assert.deepStrictEqual(lastRequest(context).data.attachments, [
                { filename: 'INV-1.pdf', content: Buffer.from('%PDF-1.7\n').toString('base64'), content_type: 'application/pdf' }
            ]);
        });

        it('makes no request when an attachment or the schedule cannot be read', async function() {

            const unreadable = createContext({ ...minimal, attachments: { ADD: [{ fileId: 'gone' }] } });
            unreadable.getFileInfo = sinon.stub().rejects(new Error('File not found'));
            await assert.rejects(SendEmail.receive(unreadable), /File not found/);

            const badDate = createContext({ ...minimal, scheduledAt: 'tomorrow-ish' });
            await assert.rejects(SendEmail.receive(badDate), /Schedule At must be a valid date and time\./);

            assert.strictEqual(unreadable.api.requests.length + badDate.api.requests.length, 0);
        });

        it('passes the API\'s refusal on as a CancelError', async function() {

            const context = createContext({ ...minimal, batchId: 'b1' });
            context.api.failNext(httpError(422, 'validation_error', 'batch_id: Valid only together with scheduled_at.'));

            await assert.rejects(SendEmail.receive(context), error => {
                assert(error instanceof context.CancelError);
                assert.match(error.message, /^Mailkube API error \(422 validation_error\): batch_id: Valid only/);
                return true;
            });
        });
    });

    describe('lib Find helpers', function() {

        const context = { CancelError: class CancelError extends Error {} };

        it('accepts a scheduled email UUID only', function() {

            const id = '8f1d2c3b-4a5e-6f70-8910-a1b2c3d4e5f6';
            assert.strictEqual(lib.emailIdSegment(context, ` ${id} `), id);
            for (const bad of ['..', 'abc', `${id}/x`, `../${id}`, 42]) {
                assert.throws(() => lib.emailIdSegment(context, bad),
                    /Scheduled Email ID must be the UUID Send Email returned/);
            }
        });

        it('normalizes a multiselect from an array or a comma string', function() {

            assert.deepStrictEqual(lib.normalizeMultiselectInput(['scheduled'], context, 'Status'), ['scheduled']);
            assert.deepStrictEqual(lib.normalizeMultiselectInput('scheduled, failed,', context, 'Status'), ['scheduled', 'failed']);
            assert.throws(() => lib.normalizeMultiselectInput(5, context, 'Status'), /Status must be a string or an array/);
        });

        it('sends each output type', async function() {

            const records = [{ id: 'a', tags: [{ name: 'n', value: 'v' }] }, { id: 'b', tags: null }];

            const first = createContext();
            await lib.sendArrayOutput({ context: first, outputType: 'first', records });
            assert.deepStrictEqual(first.sendJson.args, [[{ ...records[0], index: 0, count: 2 }, 'out']]);

            const each = createContext();
            await lib.sendArrayOutput({ context: each, outputType: 'object', records });
            assert.deepStrictEqual(each.sendJson.args.map(args => args[0].index), [0, 1]);

            const all = createContext();
            await lib.sendArrayOutput({ context: all, records });
            assert.deepStrictEqual(all.sendJson.args, [[{ result: records, count: 2 }, 'out']]);

            const file = createContext();
            file.saveFileStream = sinon.stub().resolves({ fileId: 'file-1' });
            await lib.sendArrayOutput({ context: file, outputType: 'file', records });
            const [fileName, buffer] = file.saveFileStream.firstCall.args;
            assert.strictEqual(fileName, 'mailkube-objects-export-Foo.csv');
            assert.strictEqual(buffer.toString(), 'id,tags\na,"[{""name"":""n"",""value"":""v""}]"\nb,');
            assert.deepStrictEqual(file.sendJson.args, [[{ fileId: 'file-1' }, 'out']]);

            const prefixed = createContext({}, { config: { outputFilePrefix: 'acme' } });
            prefixed.flowDescriptor = { 'componentId-1': {} };
            prefixed.saveFileStream = sinon.stub().resolves({ fileId: 'file-2' });
            await lib.sendArrayOutput({ context: prefixed, outputType: 'file', records: [] });
            assert.deepStrictEqual(prefixed.saveFileStream.firstCall.args.map(String), ['acme-componentId-1.csv', '']);
        });

        it('refuses an empty first item and an unknown output type', async function() {

            const context = createContext();
            await assert.rejects(lib.sendArrayOutput({ context, outputType: 'first', records: [] }), /No records available/);
            await assert.rejects(lib.sendArrayOutput({ context, outputType: 'xml', records: [{}] }), /Unsupported outputType xml/);
        });

        it('describes the output port for each output type', async function() {

            const itemSchema = { id: { type: 'string', title: 'ID' } };
            const options = async outputType => {
                const context = createContext();
                await lib.getOutputPortOptions(context, outputType, itemSchema, { label: 'Items', value: 'result' });
                return context.sendJson.firstCall && context.sendJson.firstCall.args;
            };

            assert.deepStrictEqual((await options('first'))[0].map(option => option.value), ['index', 'count', 'id']);
            assert.deepStrictEqual((await options('object'))[0][2], { label: 'ID', value: 'id', schema: { type: 'string' } });
            assert.deepStrictEqual(await options('array'), [[{
                label: 'Items', value: 'result',
                schema: { type: 'array', items: { type: 'object', properties: itemSchema } }
            }], 'out']);
            assert.deepStrictEqual(await options('file'), [[{ label: 'File ID', value: 'fileId' }], 'out']);
            assert.strictEqual(await options('xml'), null);
        });
    });

    describe('Get Scheduled Email', function() {

        const GetScheduledEmail = load('GetScheduledEmail');

        it('gets the email by ID', async function() {

            const context = createContext();
            const [id] = await schedule(context.api, [3], 'b1');
            context.messages.in.content = { id };

            await GetScheduledEmail.receive(context);

            assert.strictEqual(lastRequest(context).method, 'GET');
            assert.strictEqual(lastRequest(context).url, `${BASE}/scheduled-emails/${id}`);
            const [output, port] = context.sendJson.firstCall.args;
            assert.strictEqual(port, 'out');
            assert.strictEqual(output.id, id);
            assert.strictEqual(output.status, 'scheduled');
            assert.strictEqual(output.batch_id, 'b1');
        });

        it('requires a UUID before any request, and stops on an unknown one', async function() {

            const missing = createContext({});
            await assert.rejects(GetScheduledEmail.receive(missing), /Scheduled Email ID is required!/);
            const bad = createContext({ id: '../api-keys/me' });
            await assert.rejects(GetScheduledEmail.receive(bad), error => error instanceof bad.CancelError);
            assert.strictEqual(missing.api.requests.length + bad.api.requests.length, 0);

            const unknown = createContext({ id: '00000000-0000-4000-8000-000000000000' });
            await assert.rejects(GetScheduledEmail.receive(unknown), /404 scheduled_email_not_found/);
        });
    });

    describe('Find Scheduled Emails', function() {

        const FindScheduledEmails = load('FindScheduledEmails');

        it('sends the filters as query parameters', async function() {

            const context = createContext({
                status: ['scheduled', 'failed'],
                batchId: 'b1',
                scheduledAtFrom: '2026-12-01T01:00:00+01:00',
                scheduledAtTo: '2026-12-31T00:00:00Z'
            });

            await FindScheduledEmails.receive(context);

            assert.strictEqual(context.api.requests.length, 1);
            assert.strictEqual(lastRequest(context).url, `${BASE}/scheduled-emails`);
            assert.deepStrictEqual(lastRequest(context).params, {
                status: 'scheduled,failed',
                batch_id: 'b1',
                scheduled_at_gte: '2026-12-01T00:00:00.000Z',
                scheduled_at_lte: '2026-12-31T00:00:00.000Z'
            });
        });

        it('takes a comma-separated status and sends no empty filter', async function() {

            const context = createContext({ status: 'canceled,failed', batchId: '', scheduledAtFrom: '', scheduledAtTo: '' });

            await FindScheduledEmails.receive(context);

            assert.deepStrictEqual(lastRequest(context).params, { status: 'canceled,failed' });
        });

        it('reads one page, latest scheduled first, even when more exist', async function() {

            const context = createContext({ outputType: 'array' });
            await schedule(context.api, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
            const before = context.api.requests.length;

            await FindScheduledEmails.receive(context);

            assert.strictEqual(context.api.requests.length, before + 1);
            const [output, port] = context.sendJson.firstCall.args;
            assert.strictEqual(port, 'out');
            assert.strictEqual(output.count, 10);
            assert.deepStrictEqual(output.result.map(email => email.subject).slice(0, 2), ['Day 12', 'Day 11']);
        });

        it('sends the first match with its index', async function() {

            const context = createContext({ batchId: 'b2', outputType: 'first' });
            const [id] = await schedule(context.api, [2], 'b2');
            await schedule(context.api, [3], 'other');

            await FindScheduledEmails.receive(context);

            assert.deepStrictEqual(context.sendJson.firstCall.args[0].id, id);
            assert.deepStrictEqual(context.sendJson.firstCall.args[0].count, 1);
        });

        it('sends the filters to notFound when nothing matches', async function() {

            const context = createContext({ status: ['failed'], batchId: 'none' });

            await FindScheduledEmails.receive(context);

            assert.deepStrictEqual(context.sendJson.firstCall.args, [{ status: 'failed', batch_id: 'none' }, 'notFound']);
        });

        it('treats a body without data as nothing found', async function() {

            const context = createContext({});
            context.httpRequest = sinon.stub().resolves({ status: 200, data: {} });

            await FindScheduledEmails.receive(context);

            assert.deepStrictEqual(context.sendJson.firstCall.args, [{}, 'notFound']);
        });

        it('refuses an invalid bound before any request', async function() {

            const context = createContext({ scheduledAtTo: 'soon' });

            await assert.rejects(FindScheduledEmails.receive(context), /Scheduled To must be a valid date and time\./);
            assert.strictEqual(context.api.requests.length, 0);
        });

        it('describes its output without a request', async function() {

            const context = createContext({ outputType: 'array' });
            context.properties = { generateOutputPortOptions: true };

            await FindScheduledEmails.receive(context);

            assert.strictEqual(context.api.requests.length, 0);
            const [[option]] = context.sendJson.firstCall.args;
            assert.strictEqual(option.value, 'result');
            assert.deepStrictEqual(option.schema.items.properties, FindScheduledEmails.ITEM_SCHEMA.properties);
        });

        it('exports the same item schema Get Scheduled Email declares', function() {

            const get = require(path.join(ROOT, 'core/GetScheduledEmail/component.json'));
            assert.deepStrictEqual(FindScheduledEmails.ITEM_SCHEMA, get.outPorts[0].schema);
        });
    });

    describe('Update Scheduled Email', function() {

        const UpdateScheduledEmail = load('UpdateScheduledEmail');

        it('reschedules with PATCH and sends {}', async function() {

            const context = createContext();
            const [id] = await schedule(context.api, [3], 'b1');
            context.messages.in.content = { id, scheduledAt: '2026-12-20T10:00:00+01:00', batchId: '' };

            await UpdateScheduledEmail.receive(context);

            const request = lastRequest(context);
            assert.strictEqual(request.method, 'PATCH');
            assert.strictEqual(request.url, `${BASE}/scheduled-emails/${id}`);
            assert.deepStrictEqual(request.data, { scheduled_at: '2026-12-20T09:00:00.000Z' });
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{}, 'out']);
            assert.strictEqual(context.api.scheduled.get(id).batch_id, 'b1');
        });

        it('moves the email to another batch', async function() {

            const context = createContext();
            const [id] = await schedule(context.api, [3], 'b1');
            context.messages.in.content = { id, scheduledAt: '2026-12-20T09:00:00Z', batchId: 'b2' };

            await UpdateScheduledEmail.receive(context);

            assert.deepStrictEqual(lastRequest(context).data, { scheduled_at: '2026-12-20T09:00:00.000Z', batch_id: 'b2' });
            assert.strictEqual(context.api.scheduled.get(id).batch_id, 'b2');
        });

        it('asserts its required inputs before any request', async function() {

            const id = '8f1d2c3b-4a5e-6f70-8910-a1b2c3d4e5f6';
            for (const [input, message] of [[{ scheduledAt: '2026-12-20T09:00:00Z' }, /Scheduled Email ID is required!/],
                [{ id }, /Schedule At is required!/], [{ id, scheduledAt: 'x' }, /Schedule At must be a valid date and time/]]) {
                const context = createContext(input);
                await assert.rejects(UpdateScheduledEmail.receive(context), message);
                assert.strictEqual(context.api.requests.length, 0);
            }
        });
    });

    describe('Cancel Scheduled Email', function() {

        const CancelScheduledEmail = load('CancelScheduledEmail');

        it('cancels with DELETE and sends {}, then refuses a second cancel', async function() {

            const context = createContext();
            const [id] = await schedule(context.api, [3]);
            context.messages.in.content = { id };

            await CancelScheduledEmail.receive(context);

            assert.strictEqual(lastRequest(context).method, 'DELETE');
            assert.strictEqual(lastRequest(context).url, `${BASE}/scheduled-emails/${id}`);
            assert.strictEqual('data' in lastRequest(context) && lastRequest(context).data, undefined);
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{}, 'out']);
            assert.strictEqual(context.api.scheduled.get(id).status, 'canceled');

            await assert.rejects(CancelScheduledEmail.receive(context), error => {
                assert(error instanceof context.CancelError);
                assert.match(error.message, /^Mailkube API error \(422 scheduled_email_not_pending\)/);
                return true;
            });
        });

        it('requires a UUID before any request', async function() {

            const missing = createContext({ id: '' });
            await assert.rejects(CancelScheduledEmail.receive(missing), /Scheduled Email ID is required!/);
            const bad = createContext({ id: 'batch-1' });
            await assert.rejects(CancelScheduledEmail.receive(bad), /must be the UUID/);
            assert.strictEqual(missing.api.requests.length + bad.api.requests.length, 0);
        });
    });

    describe('Scheduled Email Batch', function() {

        const UpdateScheduledEmailBatch = load('UpdateScheduledEmailBatch');
        const CancelScheduledEmailBatch = load('CancelScheduledEmailBatch');

        it('encodes the batch ID and refuses one that would change the path', function() {

            const context = { CancelError: class CancelError extends Error {} };
            assert.strictEqual(lib.batchIdSegment(context, 'spring sale #1?'), 'spring%20sale%20%231%3F');
            assert.strictEqual(lib.batchIdSegment(context, 'x'.repeat(64)), 'x'.repeat(64));
            for (const bad of ['.', '..', 'a/b', 'x'.repeat(65)]) {
                assert.throws(() => lib.batchIdSegment(context, bad), /Batch ID must be 1 to 64 characters/);
            }
        });

        it('reschedules the batch and passes the count through', async function() {

            const context = createContext({ batchId: 'spring sale', scheduledAt: '2026-12-20T10:00:00+01:00' });
            await schedule(context.api, [2, 3], 'spring sale');

            await UpdateScheduledEmailBatch.receive(context);

            const request = lastRequest(context);
            assert.strictEqual(request.method, 'PATCH');
            assert.strictEqual(request.url, `${BASE}/scheduled-emails/batches/spring%20sale`);
            assert.deepStrictEqual(request.data, { scheduled_at: '2026-12-20T09:00:00.000Z' });
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{
                object: 'scheduled_email.batch',
                batch_id: 'spring sale',
                rescheduled_count: 2,
                scheduled_at: '2026-12-20T09:00:00.000Z'
            }, 'out']);
        });

        it('cancels the batch and reports 0 for an unknown one', async function() {

            const context = createContext({ batchId: 'b1' });
            await schedule(context.api, [2], 'b1');

            await CancelScheduledEmailBatch.receive(context);
            await CancelScheduledEmailBatch.receive(context);

            assert.strictEqual(lastRequest(context).method, 'DELETE');
            assert.strictEqual(lastRequest(context).url, `${BASE}/scheduled-emails/batches/b1`);
            assert.deepStrictEqual(context.sendJson.args.map(args => args[0].canceled_count), [1, 0]);
            assert.deepStrictEqual(context.sendJson.firstCall.args,
                [{ object: 'scheduled_email.batch', batch_id: 'b1', canceled_count: 1 }, 'out']);
        });

        it('asserts its inputs before any request', async function() {

            const cases = [
                [UpdateScheduledEmailBatch, { scheduledAt: '2026-12-20T09:00:00Z' }, /Batch ID is required!/],
                [UpdateScheduledEmailBatch, { batchId: 'b1' }, /Schedule At is required!/],
                [UpdateScheduledEmailBatch, { batchId: '..', scheduledAt: '2026-12-20T09:00:00Z' }, /Batch ID must be/],
                [CancelScheduledEmailBatch, {}, /Batch ID is required!/],
                [CancelScheduledEmailBatch, { batchId: 'a/b' }, /Batch ID must be/]
            ];
            for (const [component, input, message] of cases) {
                const context = createContext(input);
                await assert.rejects(component.receive(context), message);
                assert.strictEqual(context.api.requests.length, 0);
            }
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
            assert.deepStrictEqual(limits, {
                send: [10, 1000],
                scheduled: [60, 60000],
                batch: [20, 60000],
                apiKey: [15, 60000]
            });
            for (const rule of rules) {
                assert.strictEqual(rule.throttling, 'window-sliding');
                assert.strictEqual(rule.scope, 'userId');
            }
        });
    });
});
