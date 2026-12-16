'use strict';
/* eslint-disable no-underscore-dangle */

const assert = require('assert');
const path = require('path');
const Module = require('module');

// appmixer.mcpservers.upstash_context7_mcp: Call Tool reads the tool's input schema and calls it
// over one connection, waits long enough, lets a rate-limited call be retried and closes its
// connection; MCP - Context7 runs only the selected tools and answers errors as text. Context7 is
// used without a key, so no header is sent and there is no auth.js.

const DIR = path.join(__dirname, '../../src/appmixer/mcpservers/upstash_context7_mcp');

const QUERY_DOCS_SCHEMA = {
    type: 'object',
    properties: {
        libraryId: { type: 'string' },
        query: { type: 'string' },
        language: { type: 'string' },
        version: { type: 'string' }
    },
    required: ['libraryId', 'query']
};

// Fake MCP SDK: records the calls, answers with what the test sets.
const sdk = {};
const resetSdk = () => {
    Object.assign(sdk, {
        calls: [],
        connects: 0,
        closes: 0,
        transportOptions: null,
        connectError: null,
        callToolResult: { content: [{ type: 'text', text: 'app.get(\'/\', handler)' }] }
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
                return { tools: [{ name: 'query-docs', inputSchema: QUERY_DOCS_SCHEMA }] };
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
        StreamableHTTPClientTransport: class {
            constructor(url, options) {
                sdk.transportUrl = url.toString();
                sdk.transportOptions = options;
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
        auth: {},
        properties: { tool: 'query-docs' },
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

describe('mcpservers upstash_context7_mcp', function() {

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

        it('calls the tool with its inputs over one connection, without credentials', async function() {
            const context = makeContext({
                libraryId: '/expressjs/express',
                query: 'How to define a GET route',
                language: ''
            });

            await CallTool.receive(context);

            const call = sdk.calls.find(item => item.method === 'callTool');
            assert.deepStrictEqual(call.params, {
                name: 'query-docs',
                arguments: { libraryId: '/expressjs/express', query: 'How to define a GET route', language: '' }
            });
            assert.deepStrictEqual(context.sent, [{ data: { output: 'app.get(\'/\', handler)' }, port: 'out' }]);
            assert.deepStrictEqual(sdk.calls.map(item => item.method), ['listTools', 'callTool']);
            assert.strictEqual(sdk.connects, 1, 'listTools and callTool share one connection');
            assert.strictEqual(sdk.closes, 1);
            assert.strictEqual(sdk.transportUrl, 'https://mcp.context7.com/mcp');
            assert.deepStrictEqual(sdk.transportOptions.requestInit.headers, {});
        });

        it('converts text-field inputs to the types of an input schema and drops empty ones', function() {
            const schema = {
                type: 'object',
                properties: {
                    topics: { type: 'array', items: { type: 'string' } },
                    tokens: { type: 'integer' },
                    exact: { type: 'boolean' },
                    filter: { type: 'object' },
                    query: { type: 'string' }
                }
            };
            const args = lib.coerceArguments({
                topics: 'routing, middleware',
                tokens: '2000',
                exact: 'true',
                filter: '',
                query: ' keep as is '
            }, schema, { CancelError });

            assert.deepStrictEqual(args, {
                topics: ['routing', 'middleware'],
                tokens: 2000,
                exact: true,
                query: ' keep as is '
            });
            assert.throws(
                () => lib.coerceArguments({ tokens: 'many' }, schema, { CancelError }),
                err => err instanceof CancelError && /tokens must be a number/.test(err.message)
            );
        });

        it('waits up to 5 minutes for a request, longer than the SDK default of 60 s', async function() {
            await CallTool.receive(makeContext({ libraryId: '/expressjs/express', query: 'routing' }));

            sdk.calls.forEach(call => assert.strictEqual(call.options.timeout, 5 * 60 * 1000, call.method));
        });

        it('fails with a retryable error on the rate limit and cancels on other tool errors', async function() {
            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'Rate limited or quota exceeded (429). Try again later.' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ libraryId: '/x/y', query: 'q' })),
                err => !(err instanceof CancelError) && /Context7 rate limit/.test(err.message)
            );

            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'MCP error -32602: Input validation error' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ libraryId: '/x/y', query: 'q' })),
                err => err instanceof CancelError && /failed: MCP error -32602/.test(err.message)
            );
        });

        it('cancels without retries when Context7 refuses the request, and closes the connection', async function() {
            sdk.connectError = Object.assign(
                new Error('Streamable HTTP error: Error POSTing to endpoint: Forbidden'),
                { code: 403 }
            );
            await assert.rejects(
                CallTool.receive(makeContext({ libraryId: '/x/y', query: 'q' })),
                err => err instanceof CancelError && /^Context7 refused the request \(HTTP 403\)/.test(err.message)
            );
            assert.strictEqual(sdk.closes, 1);
        });

        it('names the network cause instead of "fetch failed"', async function() {
            sdk.connectError = Object.assign(new TypeError('fetch failed'), {
                cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
            });
            await assert.rejects(
                CallTool.receive(makeContext({ libraryId: '/x/y', query: 'q' })),
                err => !(err instanceof CancelError) && err.message === 'Cannot reach the Context7 MCP server: ECONNREFUSED'
            );
        });
    });

    describe('MCP - Context7 (MCPServer)', function() {

        it('refuses a tool left out of the Tools selection without calling the server', async function() {
            const context = makeWebhookContext({ name: 'query-docs', arguments: {} }, ['resolve-library-id']);

            await MCPServer.receive(context);

            assert.strictEqual(context.responded.status, 200);
            assert.match(context.responded.body, /^Error calling tool: the tool query-docs is not enabled/);
            assert.strictEqual(sdk.connects, 0, 'the MCP server is not contacted');
        });

        it('calls a selected tool, and any tool when nothing is selected', async function() {
            const selected = makeWebhookContext({ name: 'query-docs', arguments: {} }, ['query-docs']);
            await MCPServer.receive(selected);
            assert.deepStrictEqual(selected.responded, { body: 'app.get(\'/\', handler)', status: 200 });

            const all = makeWebhookContext({ name: 'query-docs', arguments: {} }, undefined);
            await MCPServer.receive(all);
            assert.deepStrictEqual(all.responded, { body: 'app.get(\'/\', handler)', status: 200 });
        });

        it('answers a failed call with the reason as text and status 200, for the agent\'s model', async function() {
            sdk.connectError = Object.assign(new Error('MCP error -32001: Request timed out'), { code: -32001 });
            const context = makeWebhookContext({ name: 'query-docs', arguments: {} }, undefined);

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
});
