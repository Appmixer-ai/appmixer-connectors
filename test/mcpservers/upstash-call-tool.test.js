'use strict';
/* eslint-disable no-underscore-dangle */

const assert = require('assert');
const path = require('path');
const Module = require('module');

// appmixer.mcpservers.upstash_mcp_server: Call Tool sends inputs typed into text fields with the
// types of the tool's input schema, waits up to 5 minutes, lets a rate-limited call be retried and
// closes its one connection; MCP - Upstash runs only the selected tools and answers errors as
// text; validate never passes on an error holding the email and API key.

const DIR = path.join(__dirname, '../../src/appmixer/mcpservers/upstash_mcp_server');

const SCHEMAS = {
    logs_list: {
        type: 'object',
        properties: {
            service: { type: 'string', enum: ['qstash', 'workflow'] },
            region: { type: 'string', enum: ['eu', 'us'] },
            count: { type: 'integer' }
        },
        required: ['service', 'region']
    },
    redis_get_insights: {
        type: 'object',
        properties: {
            databaseId: { type: 'string' },
            metrics: { type: 'array', items: { type: 'string' } },
            replica: { type: 'string' }
        },
        required: ['databaseId']
    },
    redis_run_command: {
        type: 'object',
        properties: {
            databaseId: { type: 'string' },
            commands: { type: 'array', items: { type: 'array', items: { type: 'string' } } }
        },
        required: ['databaseId', 'commands']
    },
    qstash_list_users: {
        type: 'object',
        properties: {
            region: { type: 'string' },
            include_credentials: { type: 'boolean' }
        }
    }
};

// Fake MCP SDK: records the calls, answers with what the test sets.
const sdk = {};
const resetSdk = () => {
    Object.assign(sdk, {
        calls: [],
        connects: 0,
        closes: 0,
        connectError: null,
        callToolResult: { content: [{ type: 'text', text: '{"events": []}' }] }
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
                return { tools: Object.entries(SCHEMAS).map(([name, inputSchema]) => ({ name, inputSchema })) };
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

const makeContext = (content, tool = 'logs_list') => {
    const context = {
        flowId: 'flow',
        componentId: 'component',
        config: {},
        auth: { UPSTASH_EMAIL: 'user@example.com', UPSTASH_API_KEY: 'key' },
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

describe('mcpservers upstash_mcp_server', function() {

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
            const context = makeContext({ service: 'qstash', region: 'eu', count: '1' });

            await CallTool.receive(context);

            const call = sdk.calls.find(item => item.method === 'callTool');
            assert.deepStrictEqual(call.params, {
                name: 'logs_list',
                arguments: { service: 'qstash', region: 'eu', count: 1 }
            });
            assert.deepStrictEqual(context.sent, [{ data: { output: '{"events": []}' }, port: 'out' }]);
            assert.deepStrictEqual(sdk.calls.map(item => item.method), ['listTools', 'callTool']);
            assert.strictEqual(sdk.connects, 1, 'listTools and callTool share one connection');
            assert.strictEqual(sdk.closes, 1);
        });

        it('converts lists, nested arrays and booleans typed as text', async function() {
            const insights = makeContext({ databaseId: 'db', metrics: 'throughput, latency' }, 'redis_get_insights');
            await CallTool.receive(insights);
            assert.deepStrictEqual(sdk.calls.find(item => item.method === 'callTool').params.arguments, {
                databaseId: 'db',
                metrics: ['throughput', 'latency']
            });

            assert.deepStrictEqual(lib.coerceArguments(
                { databaseId: 'db', commands: '[["GET", "key"]]' }, SCHEMAS.redis_run_command, { CancelError }),
            { databaseId: 'db', commands: [['GET', 'key']] });
            assert.deepStrictEqual(lib.coerceArguments(
                { region: 'eu', include_credentials: 'false' }, SCHEMAS.qstash_list_users, { CancelError }),
            { region: 'eu', include_credentials: false });
        });

        it('leaves values that already have the right type and drops empty optional fields', function() {
            const args = lib.coerceArguments({
                databaseId: 'db',
                metrics: ['throughput'],
                replica: ''
            }, SCHEMAS.redis_get_insights, { CancelError });

            assert.deepStrictEqual(args, { databaseId: 'db', metrics: ['throughput'], replica: '' });
            assert.deepStrictEqual(
                lib.coerceArguments({ service: 'qstash', count: '' }, SCHEMAS.logs_list, { CancelError }),
                { service: 'qstash' }
            );
        });

        it('refuses a value that does not parse, and still closes the connection', async function() {
            await assert.rejects(
                CallTool.receive(makeContext({ service: 'qstash', region: 'eu', count: 'ten' })),
                err => err instanceof CancelError && err.message === 'count must be a number, got "ten".'
            );
            assert.strictEqual(sdk.closes, 1);
            await assert.rejects(
                CallTool.receive(makeContext({ databaseId: 'db', commands: 'GET key' }, 'redis_run_command')),
                err => err instanceof CancelError
                    && /commands must be a JSON array, for example \[\["GET", "key"\]\]/.test(err.message)
            );
        });

        it('waits up to 5 minutes for a request, longer than the SDK default of 60 s', async function() {
            await CallTool.receive(makeContext({ service: 'qstash', region: 'eu' }));

            assert.strictEqual(sdk.calls.length, 2);
            sdk.calls.forEach(call => assert.strictEqual(call.options.timeout, 5 * 60 * 1000, call.method));
        });

        it('fails with a retryable error on the rate limit and cancels on other tool errors', async function() {
            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'Upstash API request failed (429 GET /v2/redis/databases): Too Many Requests' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ service: 'qstash', region: 'eu' })),
                err => !(err instanceof CancelError) && /hit the Upstash rate limit/.test(err.message)
            );

            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'Upstash API request failed (401 GET /v2/redis/databases): {"error":"Unauthorized"}' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ service: 'qstash', region: 'eu' })),
                err => err instanceof CancelError
                    && /^Tool logs_list failed: Upstash API request failed \(401/.test(err.message)
            );
        });

        it('cancels without retries when the server rejects the credentials, and closes the connection', async function() {
            sdk.connectError = Object.assign(
                new Error('Streamable HTTP error: Error POSTing to endpoint: Unauthorized'),
                { code: 401 }
            );
            await assert.rejects(
                CallTool.receive(makeContext({ service: 'qstash', region: 'eu' })),
                err => err instanceof CancelError
                    && /Upstash rejected the email and API key \(HTTP 401\)/.test(err.message)
            );
            assert.strictEqual(sdk.closes, 1);
        });

        it('names the network cause instead of "fetch failed"', async function() {
            sdk.connectError = Object.assign(new TypeError('fetch failed'), {
                cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
            });
            await assert.rejects(
                CallTool.receive(makeContext({ service: 'qstash', region: 'eu' })),
                err => !(err instanceof CancelError) && err.message === 'Cannot reach the Upstash MCP server: ECONNREFUSED'
            );
        });

        it('gives integer parameters a number field and array parameters a format hint', async function() {
            const logs = makeContext(undefined, 'logs_list');
            logs.properties.generateInspector = true;
            await CallTool.receive(logs);
            assert.strictEqual(logs.sent[0].data.inputs.count.type, 'number');

            const run = makeContext(undefined, 'redis_run_command');
            run.properties.generateInspector = true;
            await CallTool.receive(run);
            assert.strictEqual(run.sent[0].data.inputs.commands.type, 'text');
            assert.match(run.sent[0].data.inputs.commands.tooltip, /\[\["GET", "key"\]\]/);
        });
    });

    describe('MCP - Upstash (MCPServer)', function() {

        it('refuses a tool left out of the Tools selection without calling the server', async function() {
            const context = makeWebhookContext({ name: 'redis_delete_database', arguments: { databaseId: 'db' } }, ['redis_list_databases']);

            await MCPServer.receive(context);

            assert.strictEqual(context.responded.status, 200);
            assert.match(context.responded.body, /^Error calling tool: the tool redis_delete_database is not enabled/);
            assert.strictEqual(sdk.connects, 0, 'the MCP server is not contacted');
        });

        it('refuses a request that names no tool', async function() {
            const context = makeWebhookContext(undefined, undefined);

            await MCPServer.receive(context);

            assert.deepStrictEqual(context.responded, { body: 'Error calling tool: the request names no tool.', status: 200 });
            assert.strictEqual(sdk.connects, 0);
        });

        it('calls a selected tool, and any tool when nothing is selected', async function() {
            const selected = makeWebhookContext({ name: 'logs_list', arguments: {} }, 'logs_list, redis_list_databases');
            await MCPServer.receive(selected);
            assert.deepStrictEqual(selected.responded, { body: '{"events": []}', status: 200 });

            const all = makeWebhookContext({ name: 'logs_list', arguments: {} }, undefined);
            await MCPServer.receive(all);
            assert.deepStrictEqual(all.responded, { body: '{"events": []}', status: 200 });
        });

        it('answers a failed call with the reason as text and status 200, for the agent\'s model', async function() {
            sdk.connectError = Object.assign(new Error('MCP error -32001: Request timed out'), { code: -32001 });
            const context = makeWebhookContext({ name: 'logs_list', arguments: {} }, undefined);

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

        const EMAIL = 'user@example.com';
        const KEY = 'upstash-secret-key-123';
        // An error shaped like the one context.httpRequest (axios) throws: its config holds the
        // request, with the basic auth credentials.
        const httpError = (status, data) => Object.assign(new Error(`Request failed with status code ${status}`), {
            response: { status, data },
            config: { auth: { username: EMAIL, password: KEY } }
        });
        const validate = (error) => {
            const auth = require(path.join(DIR, 'auth.js')).definition();
            return auth.validate({
                InvalidTokenError,
                UPSTASH_EMAIL: EMAIL,
                UPSTASH_API_KEY: KEY,
                httpRequest: async () => {
                    throw error;
                }
            });
        };
        const keyFree = err => !JSON.stringify({ ...err, message: err.message }).includes(KEY) && !err.config;

        it('shows Upstash\'s reason for rejected credentials', async function() {
            await assert.rejects(
                validate(httpError(401, 'Unauthorized')),
                err => err.message === 'Upstash rejected the email and API key: Unauthorized' && keyFree(err)
            );
            await assert.rejects(
                validate(httpError(403, { error: 'Forbidden' })),
                err => err.message === 'Upstash rejected the email and API key: Forbidden' && keyFree(err)
            );
        });

        it('marks the account invalid when the key is rejected (401/403)', async function() {
            await assert.rejects(
                validate(httpError(401, 'Unauthorized')),
                err => err instanceof InvalidTokenError && keyFree(err)
            );
            await assert.rejects(
                validate(httpError(403, { error: 'Forbidden' })),
                err => err instanceof InvalidTokenError && keyFree(err)
            );
        });

        it('keeps a plain Error for a rate limit, a server error and a network failure', async function() {
            await assert.rejects(validate(httpError(429, {})), err => err.constructor === Error && keyFree(err));
            await assert.rejects(validate(httpError(503, {})), err => err.constructor === Error && keyFree(err));
            await assert.rejects(
                validate(Object.assign(new Error('getaddrinfo ENOTFOUND'), {
                    code: 'ENOTFOUND',
                    config: { auth: { username: EMAIL, password: KEY } }
                })),
                err => err.constructor === Error && keyFree(err)
            );
        });

        it('does not pass on the HTTP client error, whose config holds the key', async function() {
            await assert.rejects(
                validate(httpError(500, {})),
                err => err.message === 'The Upstash API answered HTTP 500.' && keyFree(err)
            );
            await assert.rejects(
                validate(Object.assign(new Error('timeout of 20000ms exceeded'), {
                    code: 'ECONNABORTED',
                    config: { auth: { username: EMAIL, password: KEY } }
                })),
                err => err.message === 'Cannot reach the Upstash API: ECONNABORTED' && keyFree(err)
            );
        });
    });
});
