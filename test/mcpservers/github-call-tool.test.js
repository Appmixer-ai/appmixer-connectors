'use strict';
/* eslint-disable no-underscore-dangle */

const assert = require('assert');
const path = require('path');
const Module = require('module');

// appmixer.mcpservers.modelcontextprotocol_server_github: Call Tool sends inputs typed into text
// fields with the types of the tool's input schema, keeps every part of a result, lets a
// rate-limited call be retried and closes its one connection; MCP - Github runs only the selected
// tools and answers errors as text; validate never passes on an error holding the token.

const DIR = path.join(__dirname, '../../src/appmixer/mcpservers/modelcontextprotocol_server_github');

const LIST_COMMITS_SCHEMA = {
    type: 'object',
    properties: {
        owner: { type: 'string' },
        repo: { type: 'string' },
        perPage: { type: 'number' },
        fields: { type: 'array', items: { type: 'string' } }
    },
    required: ['owner', 'repo']
};

// Fake MCP SDK: records the calls, answers with what the test sets.
const sdk = {};
const resetSdk = () => {
    Object.assign(sdk, {
        calls: [],
        connects: 0,
        closes: 0,
        connectError: null,
        callToolResult: { content: [{ type: 'text', text: '[{"sha":"7fd1a60"}]' }] }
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
                return { tools: [{ name: 'list_commits', inputSchema: LIST_COMMITS_SCHEMA }] };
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

const makeContext = (content, tool = 'list_commits') => {
    const context = {
        flowId: 'flow',
        componentId: 'component',
        config: {},
        auth: { GITHUB_PERSONAL_ACCESS_TOKEN: 'token' },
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

describe('mcpservers modelcontextprotocol_server_github', function() {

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
                owner: 'octocat',
                repo: 'Hello-World',
                perPage: '1',
                fields: 'sha, html_url'
            });

            await CallTool.receive(context);

            const call = sdk.calls.find(item => item.method === 'callTool');
            assert.deepStrictEqual(call.params, {
                name: 'list_commits',
                arguments: { owner: 'octocat', repo: 'Hello-World', perPage: 1, fields: ['sha', 'html_url'] }
            });
            assert.deepStrictEqual(context.sent, [{ data: { output: '[{"sha":"7fd1a60"}]' }, port: 'out' }]);
            assert.deepStrictEqual(sdk.calls.map(item => item.method), ['listTools', 'callTool']);
            assert.strictEqual(sdk.connects, 1, 'listTools and callTool share one connection');
            assert.strictEqual(sdk.closes, 1);
        });

        it('leaves values that already have the right type and drops empty optional fields', function() {
            const args = lib.coerceArguments({
                owner: 'octocat',
                perPage: 5,
                fields: '["sha"]',
                repo: 'Hello-World'
            }, LIST_COMMITS_SCHEMA, { CancelError });
            assert.deepStrictEqual(args, { owner: 'octocat', perPage: 5, fields: ['sha'], repo: 'Hello-World' });

            assert.deepStrictEqual(
                lib.coerceArguments({ owner: 'octocat', perPage: '', fields: ' ' }, LIST_COMMITS_SCHEMA, { CancelError }),
                { owner: 'octocat' }
            );
        });

        it('refuses a number field that is not a number, and still closes the connection', async function() {
            await assert.rejects(
                CallTool.receive(makeContext({ owner: 'octocat', repo: 'Hello-World', perPage: 'abc' })),
                err => err instanceof CancelError && /perPage must be a number/.test(err.message)
            );
            assert.strictEqual(sdk.closes, 1);
        });

        it('keeps every part of the result: get_file_contents sends the file as an embedded resource', async function() {
            sdk.callToolResult = {
                content: [
                    { type: 'text', text: 'successfully downloaded text file (SHA: 980a0d5)' },
                    { type: 'resource', resource: { uri: 'repo://octocat/Hello-World/contents/README', text: 'Hello World!\n' } }
                ]
            };
            const context = makeContext({ owner: 'octocat', repo: 'Hello-World', path: 'README' }, 'get_file_contents');

            await CallTool.receive(context);

            assert.deepStrictEqual(context.sent, [{
                data: { output: 'successfully downloaded text file (SHA: 980a0d5)\nHello World!\n' },
                port: 'out'
            }]);
        });

        it('waits up to 5 minutes for a request, longer than the SDK default of 60 s', async function() {
            await CallTool.receive(makeContext({ owner: 'octocat', repo: 'Hello-World' }));

            sdk.calls.forEach(call => assert.strictEqual(call.options.timeout, 5 * 60 * 1000, call.method));
        });

        it('fails with a retryable error on the rate limit and cancels on other tool errors', async function() {
            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'failed to list commits: 403 API rate limit exceeded for user ID 1.' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ owner: 'octocat', repo: 'Hello-World' })),
                err => !(err instanceof CancelError) && /GitHub rate limit/.test(err.message)
            );

            sdk.callToolResult = {
                isError: true,
                content: [{ type: 'text', text: 'Failed to get file contents. The path does not point to a file or directory.' }]
            };
            await assert.rejects(
                CallTool.receive(makeContext({ owner: 'octocat', repo: 'Hello-World' })),
                err => err instanceof CancelError && /failed: Failed to get file contents/.test(err.message)
            );
        });

        it('cancels without retries when the server rejects the token, and closes the connection', async function() {
            sdk.connectError = Object.assign(
                new Error('Streamable HTTP error: Error POSTing to endpoint: unauthorized: token authentication failed'),
                { code: 401 }
            );
            await assert.rejects(
                CallTool.receive(makeContext({ owner: 'octocat', repo: 'Hello-World' })),
                err => err instanceof CancelError && /rejected the personal access token \(HTTP 401\)/.test(err.message)
            );
            assert.strictEqual(sdk.closes, 1);
        });

        it('names the network cause instead of "fetch failed"', async function() {
            sdk.connectError = Object.assign(new TypeError('fetch failed'), {
                cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
            });
            await assert.rejects(
                CallTool.receive(makeContext({ owner: 'octocat', repo: 'Hello-World' })),
                err => !(err instanceof CancelError) && err.message === 'Cannot reach the GitHub MCP server: ECONNREFUSED'
            );
        });

        it('offers number fields for integer parameters and says how to type a list', async function() {
            const context = makeContext({}, 'list_commits');
            context.properties.generateInspector = true;

            await CallTool.receive(context);

            const { inputs } = context.sent[0].data;
            assert.strictEqual(inputs.perPage.type, 'number');
            assert.strictEqual(inputs.fields.type, 'text');
            assert.match(inputs.fields.tooltip, /comma-separated list or a JSON array/);
        });
    });

    describe('MCP - Github (MCPServer)', function() {

        it('refuses a tool left out of the Tools selection without calling the server', async function() {
            const context = makeWebhookContext({ name: 'search_repositories', arguments: {} }, ['get_me', 'get_file_contents']);

            await MCPServer.receive(context);

            assert.strictEqual(context.responded.status, 200);
            assert.match(context.responded.body, /^Error calling tool: the tool search_repositories is not enabled/);
            assert.strictEqual(sdk.connects, 0, 'the MCP server is not contacted');
        });

        it('calls a selected tool, and any tool when nothing is selected', async function() {
            const selected = makeWebhookContext({ name: 'list_commits', arguments: {} }, 'list_commits, get_me');
            await MCPServer.receive(selected);
            assert.deepStrictEqual(selected.responded, { body: '[{"sha":"7fd1a60"}]', status: 200 });

            const all = makeWebhookContext({ name: 'list_commits', arguments: {} }, undefined);
            await MCPServer.receive(all);
            assert.deepStrictEqual(all.responded, { body: '[{"sha":"7fd1a60"}]', status: 200 });
        });

        it('answers with every part of the result, file content included', async function() {
            sdk.callToolResult = {
                content: [
                    { type: 'text', text: 'successfully downloaded text file' },
                    { type: 'resource', resource: { uri: 'repo://octocat/Hello-World/contents/README', text: 'Hello World!' } }
                ]
            };
            const context = makeWebhookContext({ name: 'get_file_contents', arguments: {} }, undefined);

            await MCPServer.receive(context);

            assert.deepStrictEqual(context.responded, { body: 'successfully downloaded text file\nHello World!', status: 200 });
        });

        it('answers a failed call with the reason as text and status 200, for the agent\'s model', async function() {
            sdk.connectError = Object.assign(new Error('MCP error -32001: Request timed out'), { code: -32001 });
            const context = makeWebhookContext({ name: 'list_commits', arguments: {} }, undefined);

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

        it('answers a request that names no tool with the reason', async function() {
            const context = makeWebhookContext(undefined, undefined);

            await MCPServer.receive(context);

            assert.deepStrictEqual(context.responded, { body: 'Error calling tool: the request names no tool.', status: 200 });
            assert.strictEqual(sdk.connects, 0);
        });
    });

    describe('auth.js validate', function() {

        // The engine's auth context offers InvalidTokenError: only that marks an API key account invalid.
        class InvalidTokenError extends Error {}

        const TOKEN = 'ghp_secretToken1234567890abcdef';
        // An error shaped like the one context.httpRequest (axios) throws: its config holds the
        // request headers.
        const httpError = (status, data) => Object.assign(new Error(`Request failed with status code ${status}`), {
            response: { status, data },
            config: { headers: { Authorization: `Bearer ${TOKEN}` } }
        });
        const validate = (error) => {
            const auth = require(path.join(DIR, 'auth.js')).definition();
            return auth.validate({
                InvalidTokenError,
                GITHUB_PERSONAL_ACCESS_TOKEN: TOKEN,
                httpRequest: async () => {
                    throw error;
                }
            });
        };
        const tokenFree = err => !JSON.stringify({ ...err, message: err.message }).includes(TOKEN) && !err.config;

        it('shows GitHub\'s reason for a rejected token', async function() {
            await assert.rejects(
                validate(httpError(401, 'unauthorized: token authentication failed\n')),
                err => err.message === 'GitHub rejected the personal access token: unauthorized: token authentication failed'
                    && tokenFree(err)
            );
        });

        it('marks the account invalid when the key is rejected (401/403)', async function() {
            await assert.rejects(
                validate(httpError(401, 'unauthorized: token authentication failed\n')),
                err => err instanceof InvalidTokenError && tokenFree(err)
            );
            await assert.rejects(
                validate(httpError(403, '')),
                err => err instanceof InvalidTokenError && tokenFree(err)
            );
        });

        it('keeps a plain Error for a rate limit, a server error and a network failure', async function() {
            await assert.rejects(validate(httpError(429, {})), err => err.constructor === Error && tokenFree(err));
            await assert.rejects(validate(httpError(503, {})), err => err.constructor === Error && tokenFree(err));
            await assert.rejects(
                validate(Object.assign(new Error('getaddrinfo ENOTFOUND'), {
                    code: 'ENOTFOUND',
                    config: { headers: { Authorization: `Bearer ${TOKEN}` } }
                })),
                err => err.constructor === Error && tokenFree(err)
            );
        });

        it('does not pass on the HTTP client error, whose config holds the token', async function() {
            await assert.rejects(
                validate(httpError(500, '')),
                err => err.message === 'The GitHub MCP server answered HTTP 500.' && tokenFree(err)
            );
            await assert.rejects(
                validate(httpError(400, 'bad request: Authorization header is badly formatted\n')),
                err => err.message === 'The GitHub MCP server answered HTTP 400: bad request: Authorization header is badly formatted'
                    && tokenFree(err)
            );
            await assert.rejects(
                validate(Object.assign(new Error('timeout of 20000ms exceeded'), {
                    code: 'ECONNABORTED',
                    config: { headers: { Authorization: `Bearer ${TOKEN}` } }
                })),
                err => err.message === 'Cannot reach the GitHub MCP server: ECONNABORTED' && tokenFree(err)
            );
        });
    });
});
