'use strict';
/* eslint-disable no-underscore-dangle */

const assert = require('assert');
const path = require('path');
const Module = require('module');

// appmixer.mcpservers.translated_lara_mcp: Call Tool sends inputs typed into text fields with the
// types of the tool's input schema, waits up to 5 minutes, lets a rate-limited call be retried and
// closes its one connection; MCP - Lara Translate runs only the selected tools, answers errors as
// text and gives the agent the tool's data; validate never passes on the caught error and shows
// Lara's reason for a rejected access key.

const DIR = path.join(__dirname, '../../src/appmixer/mcpservers/translated_lara_mcp');

const TRANSLATE_SCHEMA = {
    type: 'object',
    properties: {
        text: {
            type: 'array',
            items: { type: 'object', properties: { text: { type: 'string' }, translatable: { type: 'boolean' } } }
        },
        source: { type: 'string' },
        target: { type: 'string' },
        instructions: { type: 'array', items: { type: 'string' } },
        reasoning: { type: 'boolean' },
        timeout: { type: 'number' }
    },
    required: ['text', 'target']
};

const TRANSLATE_RESULT = {
    content: [
        { type: 'text', text: 'Translated 1 segments to cs-CZ' },
        { type: 'text', text: '{"items":[{"text":"Dobré ráno","translatable":true}]}' }
    ],
    structuredContent: { items: [{ text: 'Dobré ráno', translatable: true }] }
};

// Fake MCP SDK: records the calls, answers with what the test sets.
const sdk = {};
const resetSdk = () => {
    Object.assign(sdk, {
        calls: [],
        connects: 0,
        closes: 0,
        connectError: null,
        callToolError: null,
        callToolResult: TRANSLATE_RESULT
    });
};
const stubs = {
    '@modelcontextprotocol/sdk/client/index.js': {
        Client: class {
            async connect() {
                sdk.connects++;
                if (sdk.connectError) {
                    throw sdk.connectError;
                }
            }
            async listTools(params, options) {
                sdk.calls.push({ method: 'listTools', options });
                return { tools: [{ name: 'translate', inputSchema: TRANSLATE_SCHEMA }] };
            }
            async callTool(params, resultSchema, options) {
                sdk.calls.push({ method: 'callTool', params, options });
                if (sdk.callToolError) {
                    throw sdk.callToolError;
                }
                return sdk.callToolResult;
            }
            async close() {
                sdk.closes++;
            }
        }
    },
    '@modelcontextprotocol/sdk/client/streamableHttp.js': {
        StreamableHTTPClientTransport: class {
            constructor(url, options) {
                sdk.transport = { url, options };
            }
        }
    }
};

class CancelError extends Error {}

const makeContext = (content) => {
    const context = {
        flowId: 'flow',
        componentId: 'component',
        config: {},
        auth: { LARA_ACCESS_KEY_ID: 'id', LARA_ACCESS_KEY_SECRET: 'secret' },
        properties: { tool: 'translate' },
        messages: { in: { content } },
        CancelError,
        sent: [],
        log: async () => {}
    };
    context.sendJson = async (data, port) => context.sent.push({ data, port });
    return context;
};

const makeWebhookContext = (data, tools) => {
    const context = makeContext();
    context.properties = { tools };
    context.messages = { webhook: { content: { query: { action: 'callTool' }, data } } };
    context.response = async (body, status) => {
        context.responded = { body, status };
    };
    return context;
};

describe('mcpservers translated_lara_mcp', function() {

    let originalLoad;
    let lib;
    let CallTool;
    let MCPServer;

    before(function() {
        originalLoad = Module._load;
        Module._load = function(request, ...rest) {
            if (Object.prototype.hasOwnProperty.call(stubs, request)) {
                return stubs[request];
            }
            return originalLoad.call(this, request, ...rest);
        };
        // Another test may have loaded lib.js with its own SDK fakes.
        ['lib.js', 'auth.js', 'CallTool/CallTool.js', 'MCPServer/MCPServer.js'].forEach(file => {
            delete require.cache[require.resolve(path.join(DIR, file))];
        });
        lib = require(path.join(DIR, 'lib.js'));
        CallTool = require(path.join(DIR, 'CallTool/CallTool.js'));
        MCPServer = require(path.join(DIR, 'MCPServer/MCPServer.js'));
    });

    after(function() {
        Module._load = originalLoad;
    });

    beforeEach(resetSdk);

    describe('Call Tool', function() {

        it('sends text-field inputs with the types of the input schema, over one connection', async function() {
            const context = makeContext({
                text: '[{"text": "Good morning", "translatable": true}]',
                source: 'en-US',
                target: 'cs-CZ',
                instructions: 'Translate formally, Keep it short',
                timeout: '60000',
                reasoning: false
            });

            await CallTool.receive(context);

            const call = sdk.calls.find(item => item.method === 'callTool');
            assert.deepStrictEqual(call.params, {
                name: 'translate',
                arguments: {
                    text: [{ text: 'Good morning', translatable: true }],
                    source: 'en-US',
                    target: 'cs-CZ',
                    instructions: ['Translate formally', 'Keep it short'],
                    timeout: 60000,
                    reasoning: false
                }
            });
            // The data from structuredContent, not the one-line summary.
            assert.deepStrictEqual(JSON.parse(context.sent[0].data.output), TRANSLATE_RESULT.structuredContent);
            assert.strictEqual(context.sent[0].port, 'out');
            assert.deepStrictEqual(sdk.calls.map(item => item.method), ['listTools', 'callTool']);
            assert.strictEqual(sdk.connects, 1, 'listTools and callTool share one connection');
            assert.strictEqual(sdk.closes, 1);
        });

        it('sends the access key in the Lara headers to the fixed URL', async function() {
            await CallTool.receive(makeContext({ text: '[{"text": "Hi"}]', target: 'cs-CZ' }));

            assert.strictEqual(sdk.transport.url.href, 'https://mcp.laratranslate.com/v1');
            assert.deepStrictEqual(sdk.transport.options.requestInit.headers, {
                'x-lara-access-key-id': 'id',
                'x-lara-access-key-secret': 'secret'
            });
        });

        it('leaves values that already have the right type and drops empty optional fields', function() {
            const args = lib.coerceArguments({
                text: [{ text: 'Hi' }],
                timeout: 50,
                instructions: ''
            }, TRANSLATE_SCHEMA, { CancelError });

            assert.deepStrictEqual(args, { text: [{ text: 'Hi' }], timeout: 50 });
        });

        it('refuses text that is not a JSON array, and still closes the connection', async function() {
            await assert.rejects(
                CallTool.receive(makeContext({ text: 'Good morning', target: 'cs-CZ' })),
                err => err instanceof CancelError
                    && /text must be a JSON array, for example \[\{"text"/.test(err.message)
            );
            assert.strictEqual(sdk.closes, 1);
        });

        it('waits up to 5 minutes for a request, longer than the SDK default of 60 s', async function() {
            await CallTool.receive(makeContext({ text: '[{"text": "Hi"}]', target: 'cs-CZ' }));

            assert.strictEqual(sdk.calls.length, 2);
            sdk.calls.forEach(call => assert.strictEqual(call.options.timeout, 5 * 60 * 1000, call.method));
        });

        it('fails with a retryable error on the rate limit and cancels on other tool errors', async function() {
            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'Lara API error: 429 Too Many Requests' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ text: '[]', target: 'cs-CZ' })),
                err => !(err instanceof CancelError) && /Lara Translate rate limit/.test(err.message)
            );

            sdk.callToolResult = {
                isError: true,
                content: [{
                    type: 'text',
                    text: 'Lara Translate did not accept the credentials. Reconnect the Lara Translate connector (or check the access key) and try again.'
                }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ text: '[]', target: 'cs-CZ' })),
                err => err instanceof CancelError
                    && /translate failed: Lara Translate did not accept the credentials/.test(err.message)
            );
        });

        it('cancels without retries when the server rejects the access key, and closes the connection', async function() {
            sdk.connectError = Object.assign(
                new Error('Streamable HTTP error: Error POSTing to endpoint: {"jsonrpc":"2.0","error":{"code":-32600,"message":"Unauthorized: No credentials provided"},"id":null}'),
                { code: 401 }
            );
            await assert.rejects(
                CallTool.receive(makeContext({ text: '[]', target: 'cs-CZ' })),
                err => err instanceof CancelError
                    && /rejected the access key ID and secret \(HTTP 401\)/.test(err.message)
            );
            assert.strictEqual(sdk.closes, 1);
        });

        it('names the network cause instead of "fetch failed"', async function() {
            sdk.connectError = Object.assign(new TypeError('fetch failed'), {
                cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
            });
            await assert.rejects(
                CallTool.receive(makeContext({ text: '[]', target: 'cs-CZ' })),
                err => !(err instanceof CancelError) && err.message === 'Cannot reach the Lara Translate MCP server: ECONNREFUSED'
            );
        });
    });

    describe('MCP - Lara Translate (MCPServer)', function() {

        it('refuses a tool left out of the Tools selection without calling the server', async function() {
            const context = makeWebhookContext({ name: 'delete_memory', arguments: { id: 'mem_1' } }, ['detect_language']);

            await MCPServer.receive(context);

            assert.strictEqual(context.responded.status, 200);
            assert.match(context.responded.body, /^Error calling tool: the tool delete_memory is not enabled/);
            assert.strictEqual(sdk.connects, 0, 'the MCP server is not contacted');
        });

        it('calls a selected tool, and any tool when nothing is selected, answering the summary and the data', async function() {
            const expected = 'Translated 1 segments to cs-CZ\n'
                + JSON.stringify(TRANSLATE_RESULT.structuredContent, null, 2);

            const selected = makeWebhookContext({ name: 'translate', arguments: {} }, ['translate']);
            await MCPServer.receive(selected);
            assert.deepStrictEqual(selected.responded, { body: expected, status: 200 });

            const all = makeWebhookContext({ name: 'translate', arguments: {} }, undefined);
            await MCPServer.receive(all);
            assert.deepStrictEqual(all.responded, { body: expected, status: 200 });
        });

        it('answers a failed call with the reason as text and status 200, for the agent\'s model', async function() {
            sdk.connectError = Object.assign(new Error('MCP error -32001: Request timed out'), { code: -32001 });
            const context = makeWebhookContext({ name: 'translate', arguments: {} }, undefined);

            await MCPServer.receive(context);

            assert.deepStrictEqual(context.responded, {
                body: 'Error calling tool: MCP error -32001: Request timed out',
                status: 200
            });
            assert.deepStrictEqual(context.sent, [{
                data: { output: 'Error calling tool: MCP error -32001: Request timed out' },
                port: 'out'
            }]);
        });
    });

    describe('auth.js validate', function() {

        const ID = 'lara-key-id-123';
        const SECRET = 'lara-secret-456';
        // The engine's auth context offers InvalidTokenError: only that marks an API key account invalid.
        class InvalidTokenError extends Error {}
        const validate = () => {
            const auth = require(path.join(DIR, 'auth.js')).definition();
            return auth.validate({ LARA_ACCESS_KEY_ID: ID, LARA_ACCESS_KEY_SECRET: SECRET, InvalidTokenError });
        };
        const keyFree = err => {
            const text = JSON.stringify({ ...err, message: err.message });
            return !text.includes(ID) && !text.includes(SECRET) && !err.config;
        };
        // A new error of its own, never the caught one: a plain Error or InvalidTokenError.
        const plain = err => keyFree(err) && err.constructor === Error;
        const rejected = err => keyFree(err) && err.constructor === InvalidTokenError;

        it('passes with an access key Lara accepts, calling list_languages', async function() {
            sdk.callToolResult = { content: [{ type: 'text', text: 'Supported languages: ...' }] };

            await validate();

            assert.deepStrictEqual(sdk.calls.find(item => item.method === 'callTool').params,
                { name: 'list_languages', arguments: {} });
        });

        it('shows Lara\'s reason for an access key it does not accept', async function() {
            sdk.callToolResult = {
                isError: true,
                content: [{
                    type: 'text',
                    text: 'Lara Translate did not accept the credentials. Reconnect the Lara Translate connector (or check the access key) and try again.'
                }]
            };
            await assert.rejects(
                validate(),
                err => err.message === 'Lara Translate did not accept the credentials. Reconnect the Lara Translate connector (or check the access key) and try again.'
                    && rejected(err)
            );
        });

        it('builds a new error from the status and the server\'s reason, never passing the caught one on', async function() {
            // An error that holds the request, as an HTTP client's error can.
            const withRequest = (err) => Object.assign(err, {
                config: { headers: { 'x-lara-access-key-id': ID, 'x-lara-access-key-secret': SECRET } }
            });

            sdk.connectError = withRequest(Object.assign(
                new Error('Streamable HTTP error: Error POSTing to endpoint: {"jsonrpc":"2.0","error":{"code":-32600,"message":"Unauthorized: No credentials provided"},"id":null}'),
                { code: 401 }
            ));
            await assert.rejects(validate(), err =>
                err.message === 'Lara Translate rejected the access key ID and secret: Unauthorized: No credentials provided'
                && rejected(err));

            sdk.connectError = withRequest(Object.assign(
                new Error('Streamable HTTP error: Error POSTing to endpoint: Internal Server Error'),
                { code: 500 }
            ));
            await assert.rejects(validate(), err =>
                err.message === 'The Lara Translate MCP server answered HTTP 500.' && plain(err));

            sdk.connectError = withRequest(Object.assign(new TypeError('fetch failed'), {
                cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })
            }));
            await assert.rejects(validate(), err =>
                err.message === 'Cannot reach the Lara Translate MCP server: ENOTFOUND' && plain(err));

            sdk.connectError = null;
            sdk.callToolError = withRequest(Object.assign(new Error('MCP error -32001: Request timed out'), { code: -32001 }));
            await assert.rejects(validate(), err =>
                err.message === 'Cannot reach the Lara Translate MCP server: MCP error -32001: Request timed out'
                && plain(err));
        });

        it('marks the account invalid for a 401/403 and keeps a plain Error for a 429 and a 503', async function() {
            const httpError = (code, body) => Object.assign(
                new Error(`Streamable HTTP error: Error POSTing to endpoint: ${body}`),
                { code, config: { headers: { 'x-lara-access-key-id': ID, 'x-lara-access-key-secret': SECRET } } }
            );

            sdk.connectError = httpError(401, '{"jsonrpc":"2.0","error":{"code":-32600,"message":"Unauthorized"},"id":null}');
            await assert.rejects(validate(), rejected);

            sdk.connectError = httpError(403, 'Forbidden');
            await assert.rejects(validate(), err =>
                err.message === 'Lara Translate rejected the access key ID and secret.' && rejected(err));

            sdk.connectError = httpError(429, '{"error":{"message":"Too many requests"}}');
            await assert.rejects(validate(), err =>
                err.message === 'The Lara Translate MCP server answered HTTP 429: Too many requests' && plain(err));

            sdk.connectError = httpError(503, 'Service Unavailable');
            await assert.rejects(validate(), err =>
                err.message === 'The Lara Translate MCP server answered HTTP 503.' && plain(err));
        });

        it('keeps a plain Error for a tool error that is not a rejected access key', async function() {
            sdk.callToolResult = { isError: true, content: [{ type: 'text', text: 'Rate limit exceeded. Try again later.' }] };
            await assert.rejects(validate(), err =>
                err.message === 'Rate limit exceeded. Try again later.' && plain(err));
        });
    });
});
