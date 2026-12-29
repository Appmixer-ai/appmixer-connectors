'use strict';
/* eslint-disable no-underscore-dangle */

const assert = require('assert');
const path = require('path');
const Module = require('module');

// appmixer.mcpservers.octagon_mcp: Call Tool sends inputs typed into text fields with the types of
// the tool's input schema, waits long enough for the research agents, lets a rate-limited call be
// retried and closes its one connection; MCP - Octagon runs only the selected tools and answers
// errors as text; validate never passes on an error holding the key.

const DIR = path.join(__dirname, '../../src/appmixer/mcpservers/octagon_mcp');

const TOOLS = [{
    name: 'octagon-prediction-markets-agent',
    inputSchema: {
        type: 'object',
        properties: {
            prompt: { type: 'string' },
            cache: { type: 'boolean' }
        },
        required: ['prompt']
    }
}, {
    name: 'prediction_markets_history',
    inputSchema: {
        type: 'object',
        properties: {
            event_ticker: { type: 'string' },
            limit: { type: 'number' },
            include_analysis: { type: 'boolean' }
        },
        required: ['event_ticker']
    }
}];

// Fake MCP SDK: records the calls, answers with what the test sets.
const sdk = {};
const resetSdk = () => {
    Object.assign(sdk, {
        calls: [],
        connects: 0,
        closes: 0,
        connectError: null,
        callToolResult: { content: [{ type: 'text', text: '{"kind": "discovery"}' }] }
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
                return { tools: TOOLS };
            }
            async callTool(params, resultSchema, options) {
                sdk.calls.push({ method: 'callTool', params, options });
                return sdk.callToolResult;
            }
            async close() {
                sdk.closes++;
            }
        }
    },
    '@modelcontextprotocol/sdk/client/streamableHttp.js': {
        StreamableHTTPClientTransport: class {}
    }
};

class CancelError extends Error {}

const makeContext = (content, tool = 'octagon-prediction-markets-agent') => {
    const context = {
        flowId: 'flow',
        componentId: 'component',
        config: {},
        auth: { OCTAGON_API_KEY: 'key' },
        properties: { tool },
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

describe('mcpservers octagon_mcp', function() {

    let lib;
    let CallTool;
    let MCPServer;
    let originalLoad;

    before(function() {
        originalLoad = Module._load;
        Module._load = function(request, ...rest) {
            if (Object.prototype.hasOwnProperty.call(stubs, request)) {
                return stubs[request];
            }
            return originalLoad.call(this, request, ...rest);
        };
        // Another test may have loaded lib.js with its own SDK fakes.
        ['lib.js', 'CallTool/CallTool.js', 'MCPServer/MCPServer.js'].forEach(file => {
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
            const context = makeContext({ prompt: 'Bitcoin markets?', cache: 'true' });

            await CallTool.receive(context);

            const call = sdk.calls.find(item => item.method === 'callTool');
            assert.deepStrictEqual(call.params, {
                name: 'octagon-prediction-markets-agent',
                arguments: { prompt: 'Bitcoin markets?', cache: true }
            });
            assert.deepStrictEqual(context.sent, [{ data: { output: '{"kind": "discovery"}' }, port: 'out' }]);
            assert.deepStrictEqual(sdk.calls.map(item => item.method), ['listTools', 'callTool']);
            assert.strictEqual(sdk.connects, 1, 'listTools and callTool share one connection');
            assert.strictEqual(sdk.closes, 1);
        });

        it('converts a number typed as text and drops empty optional fields', async function() {
            await CallTool.receive(makeContext(
                { event_ticker: 'KXBTCY-27JAN0100', limit: ' 5 ', include_analysis: '' },
                'prediction_markets_history'
            ));

            const call = sdk.calls.find(item => item.method === 'callTool');
            assert.deepStrictEqual(call.params.arguments, { event_ticker: 'KXBTCY-27JAN0100', limit: 5 });
        });

        it('refuses a value that does not fit the schema, and still closes the connection', async function() {
            await assert.rejects(
                CallTool.receive(makeContext({ prompt: 'x', cache: 'yes' })),
                err => err instanceof CancelError && /cache must be true or false/.test(err.message)
            );
            assert.strictEqual(sdk.closes, 1);
            assert.strictEqual(sdk.calls.filter(item => item.method === 'callTool').length, 0);
        });

        it('waits up to 5 minutes for a request, longer than the SDK default of 60 s', async function() {
            await CallTool.receive(makeContext({ prompt: 'Hi' }));

            assert.strictEqual(lib.REQUEST_TIMEOUT_MS, 5 * 60 * 1000);
            sdk.calls.forEach(call => assert.strictEqual(call.options.timeout, lib.REQUEST_TIMEOUT_MS, call.method));
        });

        it('fails with a retryable error on a rate limit and cancels on other tool errors', async function() {
            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'Octagon API error: 429 Too Many Requests' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ prompt: 'Hi' })),
                err => !(err instanceof CancelError) && /Octagon rate limit/.test(err.message)
            );

            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'Prediction markets generation and force refresh require a Plus, Pro, or Enterprise plan.' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ prompt: 'Hi' })),
                err => err instanceof CancelError && /failed: Prediction markets generation/.test(err.message)
            );
        });

        it('cancels without retries when the server rejects the key, and closes the connection', async function() {
            sdk.connectError = Object.assign(
                new Error('Streamable HTTP error: Error POSTing to endpoint: {"error":"Invalid bearer token."}'),
                { code: 401 }
            );
            await assert.rejects(
                CallTool.receive(makeContext({ prompt: 'Hi' })),
                err => err instanceof CancelError && /^Octagon rejected the API key \(HTTP 401\)/.test(err.message)
            );
            assert.strictEqual(sdk.closes, 1);
        });

        it('names the network cause instead of "fetch failed"', async function() {
            sdk.connectError = Object.assign(new TypeError('fetch failed'), {
                cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })
            });
            await assert.rejects(
                CallTool.receive(makeContext({ prompt: 'Hi' })),
                err => !(err instanceof CancelError) && err.message === 'Cannot reach the Octagon MCP server: ENOTFOUND'
            );
        });

        it('offers a number field for a number parameter and a toggle for a boolean one', async function() {
            const context = makeContext({}, 'prediction_markets_history');
            context.properties.generateInspector = true;

            await CallTool.receive(context);

            const { inputs } = context.sent[0].data;
            assert.strictEqual(inputs.limit.type, 'number');
            assert.strictEqual(inputs.include_analysis.type, 'toggle');
            assert.strictEqual(inputs.event_ticker.type, 'text');
        });
    });

    describe('MCP - Octagon (MCPServer)', function() {

        it('refuses a tool left out of the Tools selection without calling the server', async function() {
            const context = makeWebhookContext(
                { name: 'octagon-deep-research-agent', arguments: { prompt: 'x' } },
                ['octagon-agent']
            );

            await MCPServer.receive(context);

            assert.strictEqual(context.responded.status, 200);
            assert.match(context.responded.body,
                /^Error calling tool: the tool octagon-deep-research-agent is not enabled on this MCP server/);
            assert.strictEqual(sdk.connects, 0, 'the MCP server is not contacted');
        });

        it('calls a selected tool, and any tool when nothing is selected', async function() {
            const selected = makeWebhookContext({ name: 'octagon-agent', arguments: {} }, ['octagon-agent']);
            await MCPServer.receive(selected);
            assert.deepStrictEqual(selected.responded, { body: '{"kind": "discovery"}', status: 200 });

            const all = makeWebhookContext({ name: 'octagon-agent', arguments: {} }, undefined);
            await MCPServer.receive(all);
            assert.deepStrictEqual(all.responded, { body: '{"kind": "discovery"}', status: 200 });
        });

        it('answers a failed call with the reason as text and status 200, for the agent\'s model', async function() {
            sdk.connectError = Object.assign(new Error('MCP error -32001: Request timed out'), { code: -32001 });
            const context = makeWebhookContext({ name: 'octagon-agent', arguments: {} }, undefined);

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

        // The engine's auth context offers InvalidTokenError: only that marks an API key account invalid.
        class InvalidTokenError extends Error {}

        const KEY = 'oct-secret-key-123';
        // An error shaped like the one context.httpRequest (axios) throws: its config holds the
        // request headers.
        const httpError = (status, data) => Object.assign(new Error(`Request failed with status code ${status}`), {
            response: { status, data },
            config: { headers: { Authorization: `Bearer ${KEY}` } }
        });
        const validate = (error) => {
            const auth = require(path.join(DIR, 'auth.js')).definition();
            return auth.validate({
                InvalidTokenError,
                OCTAGON_API_KEY: KEY,
                httpRequest: async () => {
                    throw error;
                }
            });
        };
        const keyFree = err => !JSON.stringify({ ...err, message: err.message }).includes(KEY) && !err.config;

        it('shows Octagon\'s reason for a rejected key', async function() {
            await assert.rejects(
                validate(httpError(401, { error: 'Invalid bearer token.' })),
                err => err.message === 'Octagon rejected the API key: Invalid bearer token.' && keyFree(err)
            );
        });

        it('marks the account invalid when the key is rejected (401/403)', async function() {
            await assert.rejects(
                validate(httpError(401, { error: 'Invalid bearer token.' })),
                err => err instanceof InvalidTokenError && keyFree(err)
            );
            await assert.rejects(
                validate(httpError(403, {})),
                err => err instanceof InvalidTokenError && keyFree(err)
            );
        });

        it('keeps a plain Error for a rate limit, a server error and a network failure', async function() {
            await assert.rejects(validate(httpError(429, {})), err => err.constructor === Error && keyFree(err));
            await assert.rejects(validate(httpError(503, {})), err => err.constructor === Error && keyFree(err));
            await assert.rejects(
                validate(Object.assign(new Error('getaddrinfo ENOTFOUND'), {
                    code: 'ENOTFOUND',
                    config: { headers: { Authorization: `Bearer ${KEY}` } }
                })),
                err => err.constructor === Error && keyFree(err)
            );
        });

        it('does not pass on the HTTP client error, whose config holds the key', async function() {
            await assert.rejects(
                validate(httpError(500, 'Internal Server Error')),
                err => err.message === 'The Octagon MCP server answered HTTP 500.' && keyFree(err)
            );
            await assert.rejects(
                validate(Object.assign(new Error('timeout of 20000ms exceeded'), {
                    code: 'ECONNABORTED',
                    config: { headers: { Authorization: `Bearer ${KEY}` } }
                })),
                err => err.message === 'Cannot reach the Octagon MCP server: ECONNABORTED' && keyFree(err)
            );
        });
    });
});
