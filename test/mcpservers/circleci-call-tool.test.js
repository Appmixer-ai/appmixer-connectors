'use strict';
/* eslint-disable no-underscore-dangle */

const assert = require('assert');
const path = require('path');
const Module = require('module');

// appmixer.mcpservers.circleci_mcp_server_circleci: Call Tool sends inputs typed into text fields
// with the types of the tool's input schema (also CircleCI's ["null", "<type>"] optional
// parameters), waits up to 5 minutes, lets a rate-limited call be retried and closes its one
// connection; MCP - CircleCI runs only the selected tools, answers errors as text and gives the
// agent the structured result; validate never passes on an error holding the token.

const DIR = path.join(__dirname, '../../src/appmixer/mcpservers/circleci_mcp_server_circleci');

const LIST_RUNS_SCHEMA = {
    type: 'object',
    properties: {
        project: { type: 'string' },
        mine: { type: 'boolean' },
        limit: { type: 'integer' }
    }
};
const LIST_JOB_TESTS_SCHEMA = {
    type: 'object',
    properties: {
        job: { type: 'string' },
        all: { type: 'boolean' },
        filter: { type: ['null', 'array'], items: { type: 'string' } },
        limit: { type: 'integer' }
    },
    required: ['job']
};
const VALIDATE_CONFIG_SCHEMA = {
    type: 'object',
    properties: {
        config: { type: 'string' },
        pipeline_parameters: { type: 'object', additionalProperties: true }
    },
    required: ['config']
};
const GET_JOB_LOGS_SCHEMA = {
    type: 'object',
    properties: {
        job: { type: 'string' },
        step: { type: ['null', 'integer'] }
    },
    required: ['job']
};

const GET_ME_RESULT = {
    content: [{ type: 'text', text: 'Authenticated as e2e@example.com (id 757c1ca5-65a1-477f-81e1-ff62ca523f96)' }],
    structuredContent: { id: '757c1ca5-65a1-477f-81e1-ff62ca523f96', login: 'e2e@example.com' }
};

// Fake MCP SDK: records the calls, answers with what the test sets.
const sdk = {};
const resetSdk = () => {
    Object.assign(sdk, {
        calls: [],
        connects: 0,
        closes: 0,
        connectError: null,
        callToolResult: { content: [{ type: 'text', text: 'Found 0 run(s)' }] }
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
                return {
                    tools: [
                        { name: 'list_runs', inputSchema: LIST_RUNS_SCHEMA },
                        { name: 'list_job_tests', inputSchema: LIST_JOB_TESTS_SCHEMA },
                        { name: 'validate_config', inputSchema: VALIDATE_CONFIG_SCHEMA },
                        { name: 'get_job_logs', inputSchema: GET_JOB_LOGS_SCHEMA },
                        { name: 'get_me', inputSchema: { type: 'object' } }
                    ]
                };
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
                sdk.transport = { url, options };
            }
        }
    }
};

class CancelError extends Error {}

const makeContext = (content, tool = 'list_runs') => {
    const context = {
        flowId: 'flow',
        componentId: 'component',
        config: {},
        auth: { CIRCLECI_TOKEN: 'token' },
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

describe('mcpservers circleci_mcp_server_circleci', function() {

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
            const context = makeContext({ mine: true, limit: '1' });

            await CallTool.receive(context);

            const call = sdk.calls.find(item => item.method === 'callTool');
            assert.deepStrictEqual(call.params, { name: 'list_runs', arguments: { mine: true, limit: 1 } });
            assert.deepStrictEqual(context.sent, [{ data: { output: 'Found 0 run(s)' }, port: 'out' }]);
            assert.deepStrictEqual(sdk.calls.map(item => item.method), ['listTools', 'callTool']);
            assert.strictEqual(sdk.connects, 1, 'listTools and callTool share one connection');
            assert.strictEqual(sdk.closes, 1);
        });

        it('converts CircleCI\'s optional ["null", type] parameters and JSON objects', function() {
            assert.deepStrictEqual(
                lib.coerceArguments({ job: 'j1', filter: 'result=failure, classname=FooTest' }, LIST_JOB_TESTS_SCHEMA, { CancelError }),
                { job: 'j1', filter: ['result=failure', 'classname=FooTest'] }
            );
            assert.deepStrictEqual(
                lib.coerceArguments({ job: 'j1', step: '102' }, GET_JOB_LOGS_SCHEMA, { CancelError }),
                { job: 'j1', step: 102 }
            );
            assert.deepStrictEqual(
                lib.coerceArguments({ config: 'version: 2.1', pipeline_parameters: '{"env": "dev"}' }, VALIDATE_CONFIG_SCHEMA, { CancelError }),
                { config: 'version: 2.1', pipeline_parameters: { env: 'dev' } }
            );
        });

        it('refuses a value that does not parse, and still closes the connection', async function() {
            await assert.rejects(
                CallTool.receive(makeContext({ limit: 'ten' })),
                err => err instanceof CancelError && err.message === 'limit must be a number, got "ten".'
            );
            assert.strictEqual(sdk.closes, 1);
            await assert.rejects(
                CallTool.receive(makeContext({ config: 'x', pipeline_parameters: 'env=dev' }, 'validate_config')),
                err => err instanceof CancelError && /pipeline_parameters must be a JSON object/.test(err.message)
            );
        });

        it('sends the structured result as JSON', async function() {
            sdk.callToolResult = GET_ME_RESULT;
            const context = makeContext({}, 'get_me');

            await CallTool.receive(context);

            assert.deepStrictEqual(JSON.parse(context.sent[0].data.output), GET_ME_RESULT.structuredContent);
        });

        it('waits up to 5 minutes for a request, longer than the SDK default of 60 s', async function() {
            await CallTool.receive(makeContext({ mine: true }));

            sdk.calls.forEach(call => assert.strictEqual(call.options.timeout, 5 * 60 * 1000, call.method));
        });

        it('fails with a retryable error on the rate limit and cancels on other tool errors', async function() {
            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'CircleCI API error: 429 Too Many Requests' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ mine: true })),
                err => !(err instanceof CancelError) && /hit the CircleCI rate limit/.test(err.message)
            );

            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'validating "arguments": validating /properties/limit: type: 1 has type "string", want "integer"' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ mine: true })),
                err => err instanceof CancelError && /^Tool list_runs failed: validating/.test(err.message)
            );
        });

        it('cancels without retries when the server rejects the token, and closes the connection', async function() {
            sdk.connectError = Object.assign(
                new Error('Streamable HTTP error: Error POSTing to endpoint: {"message":"Invalid token provided."}'),
                { code: 401 }
            );
            await assert.rejects(
                CallTool.receive(makeContext({ mine: true })),
                err => err instanceof CancelError && /CircleCI rejected the API token \(HTTP 401\)/.test(err.message)
            );
            assert.strictEqual(sdk.closes, 1);
        });

        it('names the network cause instead of "fetch failed"', async function() {
            sdk.connectError = Object.assign(new TypeError('fetch failed'), {
                cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
            });
            await assert.rejects(
                CallTool.receive(makeContext({ mine: true })),
                err => !(err instanceof CancelError) && err.message === 'Cannot reach the CircleCI MCP server: ECONNREFUSED'
            );
        });

        it('does not send the token of a self-hosted CircleCI Server account to the cloud server', async function() {
            const context = makeContext({ mine: true });
            context.auth = { CIRCLECI_TOKEN: 'token', CIRCLECI_BASE_URL: 'https://circleci.example.com' };

            await assert.rejects(
                CallTool.receive(context),
                err => err instanceof CancelError && /CircleCI cloud only/.test(err.message)
            );
            assert.strictEqual(sdk.connects, 0, 'the MCP server is not contacted');
        });

        it('gives number fields for integer parameters and format hints for text fields', async function() {
            const listRuns = makeContext(undefined, 'list_runs');
            listRuns.properties.generateInspector = true;
            await CallTool.receive(listRuns);
            assert.strictEqual(listRuns.sent[0].data.inputs.limit.type, 'number');

            const listJobTests = makeContext(undefined, 'list_job_tests');
            listJobTests.properties.generateInspector = true;
            await CallTool.receive(listJobTests);
            const inputs = listJobTests.sent[0].data.inputs;
            assert.strictEqual(inputs.filter.type, 'text');
            assert.match(inputs.filter.tooltip, /comma-separated list or a JSON array/);
            assert.strictEqual(inputs.all.type, 'toggle');
        });
    });

    describe('MCP - CircleCI (MCPServer)', function() {

        it('refuses a tool left out of the Tools selection without calling the server', async function() {
            const context = makeWebhookContext({ name: 'rerun_workflow', arguments: { workflow: 'w' } }, ['get_me', 'list_runs']);

            await MCPServer.receive(context);

            assert.strictEqual(context.responded.status, 200);
            assert.match(context.responded.body, /^Error calling tool: the tool rerun_workflow is not enabled/);
            assert.strictEqual(sdk.connects, 0, 'the MCP server is not contacted');
        });

        it('calls a selected tool, and any tool when nothing is selected', async function() {
            const selected = makeWebhookContext({ name: 'list_runs', arguments: {} }, ['list_runs']);
            await MCPServer.receive(selected);
            assert.deepStrictEqual(selected.responded, { body: 'Found 0 run(s)', status: 200 });

            const all = makeWebhookContext({ name: 'list_runs', arguments: {} }, undefined);
            await MCPServer.receive(all);
            assert.deepStrictEqual(all.responded, { body: 'Found 0 run(s)', status: 200 });
        });

        it('answers with the one-line summary and the structured result, for the agent\'s model', async function() {
            sdk.callToolResult = GET_ME_RESULT;
            const context = makeWebhookContext({ name: 'get_me', arguments: {} }, ['get_me']);

            await MCPServer.receive(context);

            const [summary, ...rest] = context.responded.body.split('\n');
            assert.strictEqual(summary, GET_ME_RESULT.content[0].text);
            assert.deepStrictEqual(JSON.parse(rest.join('\n')), GET_ME_RESULT.structuredContent);
            assert.deepStrictEqual(context.sent, [{ data: { output: context.responded.body }, port: 'out' }]);
        });

        it('answers a failed call with the reason as text and status 200, for the agent\'s model', async function() {
            sdk.connectError = Object.assign(new Error('MCP error -32001: Request timed out'), { code: -32001 });
            const context = makeWebhookContext({ name: 'list_runs', arguments: {} }, undefined);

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

        const KEY = 'CCIPAT_secret_token_123';
        // An error shaped like the one context.httpRequest (axios) throws: its config holds the
        // request headers.
        const httpError = (status, data) => Object.assign(new Error(`Request failed with status code ${status}`), {
            response: { status, data },
            config: { headers: { 'Circle-Token': KEY } }
        });
        const validate = (error, fields = {}) => {
            const auth = require(path.join(DIR, 'auth.js')).definition();
            return auth.validate({
                InvalidTokenError,
                CIRCLECI_TOKEN: KEY,
                ...fields,
                httpRequest: {
                    get: async () => {
                        throw error;
                    }
                }
            });
        };
        const keyFree = err => !JSON.stringify({ ...err, message: err.message }).includes(KEY) && !err.config;

        it('shows CircleCI\'s reason for a rejected token', async function() {
            await assert.rejects(
                validate(httpError(401, 'Invalid token provided.')),
                err => err.message === 'CircleCI rejected the token: Invalid token provided.' && keyFree(err)
            );
            await assert.rejects(
                validate(httpError(401, { message: 'You must log in first.' })),
                err => err.message === 'CircleCI rejected the token: You must log in first.' && keyFree(err)
            );
        });

        it('marks the account invalid when the key is rejected (401/403)', async function() {
            await assert.rejects(
                validate(httpError(401, 'Invalid token provided.')),
                err => err instanceof InvalidTokenError && keyFree(err)
            );
            await assert.rejects(
                validate(httpError(403, '')),
                err => err instanceof InvalidTokenError && keyFree(err)
            );
        });

        it('keeps a plain Error for a rate limit, a server error and a network failure', async function() {
            await assert.rejects(validate(httpError(429, {})), err => err.constructor === Error && keyFree(err));
            await assert.rejects(validate(httpError(503, {})), err => err.constructor === Error && keyFree(err));
            await assert.rejects(
                validate(Object.assign(new Error('getaddrinfo ENOTFOUND'), {
                    code: 'ENOTFOUND',
                    config: { headers: { 'Circle-Token': KEY } }
                })),
                err => err.constructor === Error && keyFree(err)
            );
        });

        it('does not pass on the HTTP client error, whose config holds the token', async function() {
            await assert.rejects(
                validate(httpError(500, '<html><body>Internal Server Error</body></html>')),
                err => err.message === 'The CircleCI API answered HTTP 500.' && keyFree(err)
            );
            await assert.rejects(
                validate(Object.assign(new Error('timeout of 20000ms exceeded'), {
                    code: 'ECONNABORTED',
                    config: { headers: { 'Circle-Token': KEY } }
                })),
                err => err.message === 'Cannot reach the CircleCI API: ECONNABORTED' && keyFree(err)
            );
        });

        it('refuses an account of a self-hosted CircleCI Server before sending the token', async function() {
            await assert.rejects(
                validate(new Error('must not be called'), { CIRCLECI_BASE_URL: 'https://circleci.example.com' }),
                /supports CircleCI cloud only; this account is set to https:\/\/circleci.example.com/
            );
        });
    });
});
