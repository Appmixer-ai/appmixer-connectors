'use strict';
/* eslint-disable no-underscore-dangle */

const assert = require('assert');
const path = require('path');
const Module = require('module');

// appmixer.mcpservers.teamwork_mcp and appmixer.mcpservers.streamable_http_mcp follow the remote
// MCP reference (chatmcp_server_perplexity_ask): every request has a 5 minute timeout, one
// connection per component call that is closed also when connect() fails, Call Tool converts
// text inputs to the tool's types and fails on isError, MCPServer answers errors as 200 + text and
// (Teamwork) runs only the tools checked in Tools.

const MCP_DIR = path.join(__dirname, '../../src/appmixer/mcpservers');
const FILES = ['lib.js', 'CallTool/CallTool.js', 'MCPServer/MCPServer.js', 'ListTools/ListTools.js'];

const TASK_SCHEMA = {
    type: 'object',
    properties: {
        name: { type: 'string' },
        tasklist_id: { type: 'integer' },
        tag_ids: { type: 'array', items: { type: 'integer' } },
        assignees: { type: 'object' }
    },
    required: ['name', 'tasklist_id']
};

// Fake MCP SDK: records the calls, answers with what the test sets.
const sdk = {};
const resetSdk = () => {
    Object.assign(sdk, {
        calls: [],
        connects: 0,
        closes: 0,
        transports: [],
        connectError: null,
        callToolResult: { content: [{ type: 'text', text: 'Task created successfully with ID 42' }] }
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
                return { tools: [
                    { name: 'twprojects-create_task', inputSchema: TASK_SCHEMA },
                    { name: 'twprojects-get_task', inputSchema: { type: 'object', properties: { id: { type: 'integer' } } } }
                ] };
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
                sdk.transports.push({ url: url.toString(), headers: options?.requestInit?.headers });
            }
        }
    }
};

class CancelError extends Error {}

const makeContext = (content, properties, auth) => {
    const context = {
        flowId: 'flow',
        componentId: 'component',
        config: {},
        auth,
        properties,
        messages: { in: { content } },
        CancelError,
        sent: [],
        log: async () => {}
    };
    context.sendJson = async (data, port) => context.sent.push({ data, port });
    return context;
};

const makeWebhookContext = (data, properties, auth) => {
    const context = makeContext(undefined, properties, auth);
    context.messages = { webhook: { content: { query: { action: 'callTool' }, data } } };
    context.response = async (body, status) => {
        context.responded = { body, status };
    };
    return context;
};

const load = (module) => {
    const dir = path.join(MCP_DIR, module);
    // Another test may have loaded these files with its own SDK fakes.
    FILES.forEach(file => {
        delete require.cache[require.resolve(path.join(dir, file))];
    });
    return {
        lib: require(path.join(dir, 'lib.js')),
        CallTool: require(path.join(dir, 'CallTool/CallTool.js')),
        MCPServer: require(path.join(dir, 'MCPServer/MCPServer.js'))
    };
};

const http401 = () => Object.assign(
    new Error('Streamable HTTP error: Error POSTing to endpoint: {"error":"invalid_token"}'),
    { code: 401 }
);
const fetchFailed = () => Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
});

describe('mcpservers remote MCP standards (teamwork_mcp, streamable_http_mcp)', function() {

    let originalLoad;

    before(function() {
        originalLoad = Module._load;
        Module._load = function(request, ...rest) {
            if (Object.prototype.hasOwnProperty.call(stubs, request)) {
                return stubs[request];
            }
            return originalLoad.call(this, request, ...rest);
        };
    });

    after(function() {
        Module._load = originalLoad;
    });

    beforeEach(resetSdk);

    describe('teamwork_mcp', function() {

        const AUTH = { accessToken: 'tw-token' };
        let lib;
        let CallTool;
        let MCPServer;

        before(function() {
            ({ lib, CallTool, MCPServer } = load('teamwork_mcp'));
        });

        const callTool = (content) => makeContext(content, { tool: 'twprojects-create_task' }, AUTH);

        it('calls the fixed Teamwork URL with the access token as Bearer', async function() {
            await CallTool.receive(callTool({ name: 'Task', tasklist_id: 1 }));

            assert.deepStrictEqual(sdk.transports, [{
                url: 'https://mcp.ai.teamwork.com/',
                headers: { Authorization: 'Bearer tw-token' }
            }]);
        });

        it('Call Tool sends text inputs with the types of the input schema, over one connection', async function() {
            const context = callTool({
                name: 'E2E task',
                tasklist_id: '1668663',
                tag_ids: '1, 2',
                assignees: '{"userIds": [7]}'
            });

            await CallTool.receive(context);

            const call = sdk.calls.find(item => item.method === 'callTool');
            assert.deepStrictEqual(call.params, {
                name: 'twprojects-create_task',
                arguments: { name: 'E2E task', tasklist_id: 1668663, tag_ids: [1, 2], assignees: { userIds: [7] } }
            });
            assert.deepStrictEqual(context.sent, [{ data: { output: 'Task created successfully with ID 42' }, port: 'out' }]);
            assert.deepStrictEqual(sdk.calls.map(item => item.method), ['listTools', 'callTool']);
            assert.strictEqual(sdk.connects, 1, 'listTools and callTool share one connection');
            assert.strictEqual(sdk.closes, 1);
        });

        it('waits up to 5 minutes for every request', async function() {
            await CallTool.receive(callTool({ name: 'Task', tasklist_id: 1 }));

            assert.strictEqual(sdk.calls.length, 2);
            sdk.calls.forEach(call => assert.strictEqual(call.options.timeout, 5 * 60 * 1000, call.method));
        });

        it('refuses a value that does not fit the input schema, and still closes the connection', async function() {
            await assert.rejects(
                CallTool.receive(callTool({ name: 'Task', tasklist_id: 'abc' })),
                err => err instanceof CancelError && /tasklist_id must be a number/.test(err.message)
            );
            assert.strictEqual(sdk.closes, 1);
        });

        it('fails with a retryable error on the rate limit and cancels on other tool errors', async function() {
            sdk.callToolResult = { isError: true, content: [{ type: 'text', text: 'HTTP 429 Too Many Requests' }] };
            await assert.rejects(
                CallTool.receive(callTool({ name: 'Task', tasklist_id: 1 })),
                err => !(err instanceof CancelError) && /Teamwork\.com rate limit/.test(err.message)
            );

            sdk.callToolResult = { isError: true, content: [{ type: 'text', text: '403: MCP is disabled in the AI settings' }] };
            await assert.rejects(
                CallTool.receive(callTool({ name: 'Task', tasklist_id: 1 })),
                err => err instanceof CancelError && /failed: 403: MCP is disabled/.test(err.message)
            );
        });

        it('cancels without retries when the server rejects the token, and closes the client', async function() {
            sdk.connectError = http401();
            await assert.rejects(
                CallTool.receive(callTool({ name: 'Task', tasklist_id: 1 })),
                err => err instanceof CancelError
                    && err.message.startsWith('Teamwork.com rejected the access token (HTTP 401). Reconnect the account.')
            );
            assert.strictEqual(sdk.closes, 1, 'a failed connect still closes the client');
        });

        it('names the network cause instead of "fetch failed"', async function() {
            sdk.connectError = fetchFailed();
            await assert.rejects(
                CallTool.receive(callTool({ name: 'Task', tasklist_id: 1 })),
                err => !(err instanceof CancelError) && err.message === 'Cannot reach the Teamwork.com MCP server: ECONNREFUSED'
            );
        });

        it('MCPServer refuses a tool left out of Tools without contacting the server', async function() {
            const context = makeWebhookContext({ name: 'twprojects-create_task', arguments: {} }, { tools: ['twprojects-get_task'] }, AUTH);

            await MCPServer.receive(context);

            assert.strictEqual(context.responded.status, 200);
            assert.strictEqual(context.responded.body, 'Error calling tool: the tool twprojects-create_task is not enabled '
                + 'on this MCP server. Enabled: twprojects-get_task.');
            assert.strictEqual(sdk.connects, 0, 'the MCP server is not contacted');
        });

        it('MCPServer reads Tools as an array or a comma-separated string, and runs any tool when none is checked', async function() {
            const asString = makeWebhookContext({ name: 'twprojects-get_task', arguments: { id: 1 } },
                { tools: 'twprojects-create_task, twprojects-get_task' }, AUTH);
            await MCPServer.receive(asString);
            assert.strictEqual(asString.responded.status, 200);
            assert.strictEqual(asString.responded.body, 'Task created successfully with ID 42');

            // A string is split, not searched: "twprojects-get_tasks" does not enable "twprojects-get_task".
            const substring = makeWebhookContext({ name: 'twprojects-get_task', arguments: {} },
                { tools: 'twprojects-get_tasks' }, AUTH);
            await MCPServer.receive(substring);
            assert.match(substring.responded.body, /is not enabled on this MCP server/);

            const all = makeWebhookContext({ name: 'twprojects-create_task', arguments: {} }, {}, AUTH);
            await MCPServer.receive(all);
            assert.deepStrictEqual(all.responded, { body: 'Task created successfully with ID 42', status: 200 });
            assert.deepStrictEqual(all.sent, [{ data: { output: 'Task created successfully with ID 42' }, port: 'out' }]);
        });

        it('MCPServer answers a failed call with the reason as text and status 200', async function() {
            sdk.connectError = Object.assign(new Error('MCP error -32001: Request timed out'), { code: -32001 });
            const context = makeWebhookContext({ name: 'twprojects-get_task', arguments: {} }, { tools: ['twprojects-get_task'] }, AUTH);

            await MCPServer.receive(context);

            assert.deepStrictEqual(context.responded, {
                body: 'Error calling tool: MCP error -32001: Request timed out',
                status: 200
            });
        });

        it('the inspector shows integer parameters as numbers and says how to type a list', async function() {
            const inspector = await CallTool.generateInspectorForToolInputSchema(
                makeContext(undefined, { tool: 'twprojects-create_task' }, AUTH));

            assert.strictEqual(inspector.inputs.tasklist_id.type, 'number');
            assert.match(inspector.inputs.tag_ids.tooltip, /comma-separated list or a JSON array/);
            assert.match(inspector.inputs.assignees.tooltip, /JSON object/);
        });

        it('lib keeps empty and already typed values as they are', function() {
            assert.deepStrictEqual(
                lib.coerceArguments({ name: 'x', tasklist_id: 5, tag_ids: '' }, TASK_SCHEMA, { CancelError }),
                { name: 'x', tasklist_id: 5 }
            );
        });
    });

    describe('streamable_http_mcp', function() {

        const URL_WITH_KEY = 'https://mcp.example.com/secret-path-key/mcp?key=query-secret';
        const HEADERS = '{"Authorization": "Bearer header-secret"}';
        let lib;
        let CallTool;
        let MCPServer;

        before(function() {
            ({ lib, CallTool, MCPServer } = load('streamable_http_mcp'));
        });

        const callTool = (content, properties = {}) => makeContext(content,
            { url: URL_WITH_KEY, headers: HEADERS, tool: 'twprojects-create_task', ...properties });
        const noSecret = err => !/secret/.test(err.message);

        it('connects to the URL with the request headers, given as JSON text or as an object', async function() {
            await CallTool.receive(callTool({ name: 'Task' }));
            await CallTool.receive(callTool({ name: 'Task' }, { headers: { 'X-Api-Key': 'k' } }));
            await CallTool.receive(callTool({ name: 'Task' }, { headers: '' }));

            assert.deepStrictEqual(sdk.transports.map(item => item.headers), [
                { Authorization: 'Bearer header-secret' },
                { 'X-Api-Key': 'k' },
                undefined
            ]);
            assert.strictEqual(sdk.transports[0].url, URL_WITH_KEY);
        });

        it('refuses headers that are not a JSON object without repeating them', async function() {
            await assert.rejects(
                CallTool.receive(callTool({}, { headers: '{"Authorization": "Bearer header-secret"' })),
                err => err instanceof CancelError && /Request headers are not valid JSON/.test(err.message)
                    && noSecret(err)
            );
            await assert.rejects(
                CallTool.receive(callTool({}, { headers: '["header-secret"]' })),
                err => err instanceof CancelError && /must be a JSON object/.test(err.message) && noSecret(err)
            );
            await assert.rejects(
                CallTool.receive(callTool({}, { url: 'not a url' })),
                err => err instanceof CancelError && /URL must be the full address/.test(err.message)
            );
            assert.strictEqual(sdk.connects, 0);
        });

        it('Call Tool converts text inputs over one connection with a 5 minute timeout', async function() {
            const context = callTool({ name: 'Task', tasklist_id: '7', assignees: '{"userIds": [1]}' });

            await CallTool.receive(context);

            const call = sdk.calls.find(item => item.method === 'callTool');
            assert.deepStrictEqual(call.params.arguments, { name: 'Task', tasklist_id: 7, assignees: { userIds: [1] } });
            assert.deepStrictEqual(sdk.calls.map(item => item.method), ['listTools', 'callTool']);
            sdk.calls.forEach(item => assert.strictEqual(item.options.timeout, 5 * 60 * 1000, item.method));
            assert.strictEqual(sdk.connects, 1);
            assert.strictEqual(sdk.closes, 1);
        });

        it('Call Tool fails on a tool error instead of sending it as the result; a rate limit is retryable', async function() {
            sdk.callToolResult = { isError: true, content: [{ type: 'text', text: 'Unknown tool: nope' }] };
            const failed = callTool({});
            await assert.rejects(
                CallTool.receive(failed),
                err => err instanceof CancelError && err.message === 'Tool twprojects-create_task failed: Unknown tool: nope'
            );
            assert.deepStrictEqual(failed.sent, []);

            sdk.callToolResult = { isError: true, content: [{ type: 'text', text: 'Rate limit exceeded' }] };
            await assert.rejects(
                CallTool.receive(callTool({})),
                err => !(err instanceof CancelError)
                    && err.message.includes('hit the rate limit of the MCP server at https://mcp.example.com:')
                    && noSecret(err)
            );
        });

        it('Call Tool of a tool the server does not offer cancels before calling it', async function() {
            await assert.rejects(
                CallTool.receive(callTool({}, { tool: 'no-such-tool' })),
                err => err instanceof CancelError
                    && err.message === 'The MCP server at https://mcp.example.com offers no tool no-such-tool.'
            );
            assert.deepStrictEqual(sdk.calls.map(item => item.method), ['listTools']);
            assert.strictEqual(sdk.closes, 1);
        });

        it('a refused request cancels, names only the origin, and closes the client', async function() {
            sdk.connectError = http401();
            await assert.rejects(
                CallTool.receive(callTool({})),
                err => err instanceof CancelError
                    && err.message.startsWith('The MCP server at https://mcp.example.com refused the request (HTTP 401). '
                        + 'Check the request headers.')
                    && noSecret(err)
            );
            assert.strictEqual(sdk.closes, 1, 'a failed connect still closes the client');

            sdk.connectError = Object.assign(new Error('Streamable HTTP error: Error POSTing to endpoint: Not Found'), { code: 404 });
            await assert.rejects(
                CallTool.receive(callTool({})),
                err => err instanceof CancelError && /\(HTTP 404\)\. Check the URL\./.test(err.message)
            );
        });

        it('names the network cause instead of "fetch failed"', async function() {
            sdk.connectError = fetchFailed();
            await assert.rejects(
                CallTool.receive(callTool({})),
                err => !(err instanceof CancelError)
                    && err.message === 'Cannot reach the MCP server at https://mcp.example.com: ECONNREFUSED'
            );
        });

        it('MCPServer runs the named tool and answers with its text', async function() {
            const context = makeWebhookContext({ name: 'twprojects-get_task', arguments: { id: 1 } },
                { url: URL_WITH_KEY, headers: HEADERS });

            await MCPServer.receive(context);

            assert.deepStrictEqual(context.responded, { body: 'Task created successfully with ID 42', status: 200 });
            assert.deepStrictEqual(sdk.calls[0].params, { name: 'twprojects-get_task', arguments: { id: 1 } });
            assert.strictEqual(sdk.calls[0].options.timeout, 5 * 60 * 1000);
        });

        it('MCPServer answers a failed call with the reason as text and status 200', async function() {
            sdk.connectError = http401();
            const context = makeWebhookContext({ name: 'twprojects-get_task', arguments: {} },
                { url: URL_WITH_KEY, headers: HEADERS });

            await MCPServer.receive(context);

            assert.strictEqual(context.responded.status, 200);
            assert(context.responded.body.startsWith(
                'Error calling tool: The MCP server at https://mcp.example.com refused the request (HTTP 401)'));
            assert.deepStrictEqual(context.sent, [{ data: { output: context.responded.body }, port: 'out' }]);

            const noName = makeWebhookContext({}, { url: URL_WITH_KEY, headers: HEADERS });
            await MCPServer.receive(noName);
            assert.deepStrictEqual(noName.responded, { body: 'Error calling tool: the request names no tool.', status: 200 });
        });

        it('lib.originOf never returns the path or query', function() {
            assert.strictEqual(lib.originOf(URL_WITH_KEY), 'https://mcp.example.com');
            assert.strictEqual(lib.originOf('nope'), 'the URL');
        });
    });
});
