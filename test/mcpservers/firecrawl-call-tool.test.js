'use strict';
/* eslint-disable no-underscore-dangle */

const assert = require('assert');
const path = require('path');
const Module = require('module');

// appmixer.mcpservers.firecrawl_mcp: Call Tool sends inputs typed into text fields with the types
// of the tool's input schema, waits up to 5 minutes, lets a rate-limited call be retried and closes
// its one connection; MCP - Firecrawl runs only the selected tools and answers errors as text;
// validate never passes on an error holding the key.

const DIR = path.join(__dirname, '../../src/appmixer/mcpservers/firecrawl_mcp');

const SCRAPE_SCHEMA = {
    type: 'object',
    properties: {
        url: { type: 'string' },
        formats: { type: 'array', items: { type: 'string', enum: ['markdown', 'html', 'links'] } },
        waitFor: { type: 'number' },
        onlyMainContent: { type: 'boolean' },
        location: { type: 'object' },
        objective: { type: 'string' }
    },
    required: ['url', 'objective']
};

// Fake MCP SDK: records the calls, answers with what the test sets.
const sdk = {};
const resetSdk = () => {
    Object.assign(sdk, {
        calls: [],
        connects: 0,
        closes: 0,
        connectError: null,
        callToolResult: { content: [{ type: 'text', text: '{"markdown": "# Example Domain"}' }] }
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
                return { tools: [{ name: 'firecrawl_scrape', inputSchema: SCRAPE_SCHEMA }] };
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

const makeContext = (content) => {
    const context = {
        flowId: 'flow',
        componentId: 'component',
        config: {},
        auth: { FIRECRAWL_API_KEY: 'key' },
        properties: { tool: 'firecrawl_scrape' },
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

describe('mcpservers firecrawl_mcp', function() {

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
            const context = makeContext({
                url: 'https://example.com',
                formats: 'markdown, links',
                waitFor: '500',
                onlyMainContent: 'true',
                location: '{"country": "US"}',
                objective: 'page title'
            });

            await CallTool.receive(context);

            const call = sdk.calls.find(item => item.method === 'callTool');
            assert.deepStrictEqual(call.params, {
                name: 'firecrawl_scrape',
                arguments: {
                    url: 'https://example.com',
                    formats: ['markdown', 'links'],
                    waitFor: 500,
                    onlyMainContent: true,
                    location: { country: 'US' },
                    objective: 'page title'
                }
            });
            assert.deepStrictEqual(context.sent, [{ data: { output: '{"markdown": "# Example Domain"}' }, port: 'out' }]);
            assert.deepStrictEqual(sdk.calls.map(item => item.method), ['listTools', 'callTool']);
            assert.strictEqual(sdk.connects, 1, 'listTools and callTool share one connection');
            assert.strictEqual(sdk.closes, 1);
        });

        it('accepts a JSON array, leaves values that already have the right type and drops empty fields', function() {
            const args = lib.coerceArguments({
                url: 'https://example.com',
                formats: '["markdown"]',
                waitFor: 0,
                location: ''
            }, SCRAPE_SCHEMA, { CancelError });

            assert.deepStrictEqual(args, { url: 'https://example.com', formats: ['markdown'], waitFor: 0 });
        });

        it('refuses a location that is not a JSON object, and still closes the connection', async function() {
            await assert.rejects(
                CallTool.receive(makeContext({ url: 'https://example.com', location: 'US' })),
                err => err instanceof CancelError && /location must be a JSON object/.test(err.message)
            );
            assert.strictEqual(sdk.closes, 1);
        });

        it('waits up to 5 minutes for a request, longer than the SDK default of 60 s', async function() {
            await CallTool.receive(makeContext({ url: 'https://example.com' }));

            sdk.calls.forEach(call => assert.strictEqual(call.options.timeout, 5 * 60 * 1000, call.method));
        });

        it('fails with a retryable error on the rate limit and cancels on other tool errors', async function() {
            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'Rate limit exceeded. Consumed (req/min): 11, Remaining (req/min): 0.' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ url: 'https://example.com' })),
                err => !(err instanceof CancelError) && /Firecrawl rate limit/.test(err.message)
            );

            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'Unauthorized: Invalid token' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ url: 'https://example.com' })),
                err => err instanceof CancelError && /firecrawl_scrape failed: Unauthorized/.test(err.message)
            );
        });

        it('cancels without retries when the server rejects the key, and closes the connection', async function() {
            sdk.connectError = Object.assign(
                new Error('Streamable HTTP error: Error POSTing to endpoint: Unauthorized'),
                { code: 401 }
            );
            await assert.rejects(
                CallTool.receive(makeContext({ url: 'https://example.com' })),
                err => err instanceof CancelError && /Firecrawl rejected the API key \(HTTP 401\)/.test(err.message)
            );
            assert.strictEqual(sdk.closes, 1);
        });

        it('names the network cause instead of "fetch failed"', async function() {
            sdk.connectError = Object.assign(new TypeError('fetch failed'), {
                cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
            });
            await assert.rejects(
                CallTool.receive(makeContext({ url: 'https://example.com' })),
                err => !(err instanceof CancelError) && err.message === 'Cannot reach the Firecrawl MCP server: ECONNREFUSED'
            );
        });
    });

    describe('MCP - Firecrawl (MCPServer)', function() {

        it('refuses a tool left out of the Tools selection without calling the server', async function() {
            const context = makeWebhookContext({ name: 'firecrawl_crawl', arguments: {} }, ['firecrawl_scrape']);

            await MCPServer.receive(context);

            assert.strictEqual(context.responded.status, 200);
            assert.match(context.responded.body, /^Error calling tool: the tool firecrawl_crawl is not enabled/);
            assert.strictEqual(sdk.connects, 0, 'the MCP server is not contacted');
        });

        it('calls a selected tool, and any tool when nothing is selected', async function() {
            const expected = { body: '{"markdown": "# Example Domain"}', status: 200 };
            const selected = makeWebhookContext({ name: 'firecrawl_scrape', arguments: {} }, 'firecrawl_scrape');
            await MCPServer.receive(selected);
            assert.deepStrictEqual(selected.responded, expected);

            const all = makeWebhookContext({ name: 'firecrawl_scrape', arguments: {} }, undefined);
            await MCPServer.receive(all);
            assert.deepStrictEqual(all.responded, expected);
        });

        it('answers a failed call with the reason as text and status 200, for the agent\'s model', async function() {
            sdk.connectError = Object.assign(new Error('MCP error -32001: Request timed out'), { code: -32001 });
            const context = makeWebhookContext({ name: 'firecrawl_scrape', arguments: {} }, undefined);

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

        const KEY = 'fc-secret-key-123';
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
                FIRECRAWL_API_KEY: KEY,
                httpRequest: async () => {
                    throw error;
                }
            });
        };
        const keyFree = err => !JSON.stringify({ ...err, message: err.message }).includes(KEY) && !err.config;

        it('shows Firecrawl\'s reason for a rejected key', async function() {
            await assert.rejects(
                validate(httpError(401, { success: false, error: 'Unauthorized: Invalid token' })),
                err => err.message === 'Firecrawl rejected the API key: Unauthorized: Invalid token' && keyFree(err)
            );
        });

        it('marks the account invalid when the key is rejected (401/403)', async function() {
            await assert.rejects(
                validate(httpError(401, { success: false, error: 'Unauthorized: Invalid token' })),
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
                err => err.message === 'The Firecrawl API answered HTTP 500.' && keyFree(err)
            );
            await assert.rejects(
                validate(Object.assign(new Error('timeout of 20000ms exceeded'), {
                    code: 'ECONNABORTED',
                    config: { headers: { Authorization: `Bearer ${KEY}` } }
                })),
                err => err.message === 'Cannot reach the Firecrawl API: ECONNABORTED' && keyFree(err)
            );
        });
    });
});
