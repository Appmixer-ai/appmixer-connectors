'use strict';
/* eslint-disable no-underscore-dangle */

const assert = require('assert');
const path = require('path');
const Module = require('module');

// appmixer.mcpservers.chatmcp_server_perplexity_ask: Call Tool sends inputs typed into text fields
// with the types of the tool's input schema, waits long enough for perplexity_research, and lets a
// rate-limited call be retried.

const DIR = path.join(__dirname, '../../src/appmixer/mcpservers/chatmcp_server_perplexity_ask');

const ASK_SCHEMA = {
    type: 'object',
    properties: {
        messages: { type: 'array', items: { type: 'object' } },
        search_domain_filter: { type: 'array', items: { type: 'string' } },
        max_tokens: { type: 'integer' },
        search_context_size: { type: 'string' }
    },
    required: ['messages']
};

// Fake MCP SDK: records the calls, answers with what the test sets.
const sdk = { calls: [], callToolResult: null };
const stubs = {
    '@modelcontextprotocol/sdk/client/index.js': {
        Client: class {
            async connect() {}
            async listTools(params, options) {
                sdk.calls.push({ method: 'listTools', options });
                return { tools: [{ name: 'perplexity_ask', inputSchema: ASK_SCHEMA }] };
            }
            async callTool(params, resultSchema, options) {
                sdk.calls.push({ method: 'callTool', params, options });
                return sdk.callToolResult;
            }
            async close() {}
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
        auth: { PERPLEXITY_API_KEY: 'key' },
        properties: { tool: 'perplexity_ask' },
        messages: { in: { content } },
        CancelError,
        sent: [],
        log: async () => {}
    };
    context.sendJson = async (data, port) => context.sent.push({ data, port });
    return context;
};

describe('mcpservers chatmcp_server_perplexity_ask Call Tool', function() {

    let originalLoad;
    let lib;
    let CallTool;

    before(function() {
        originalLoad = Module._load;
        Module._load = function(request, ...rest) {
            if (Object.prototype.hasOwnProperty.call(stubs, request)) {
                return stubs[request];
            }
            return originalLoad.call(this, request, ...rest);
        };
        // Another test may have loaded lib.js with its own SDK fakes.
        delete require.cache[require.resolve(path.join(DIR, 'lib.js'))];
        delete require.cache[require.resolve(path.join(DIR, 'CallTool/CallTool.js'))];
        lib = require(path.join(DIR, 'lib.js'));
        CallTool = require(path.join(DIR, 'CallTool/CallTool.js'));
    });

    after(function() {
        Module._load = originalLoad;
    });

    beforeEach(function() {
        sdk.calls = [];
        sdk.callToolResult = { content: [{ type: 'text', text: 'Lima[1]' }] };
    });

    it('sends text-field inputs with the types of the input schema', async function() {
        const context = makeContext({
            messages: '[{"role": "user", "content": "Capital of Peru?"}]',
            search_domain_filter: 'wikipedia.org, britannica.com',
            max_tokens: '200',
            search_context_size: 'low'
        });

        await CallTool.receive(context);

        const call = sdk.calls.find(item => item.method === 'callTool');
        assert.deepStrictEqual(call.params, {
            name: 'perplexity_ask',
            arguments: {
                messages: [{ role: 'user', content: 'Capital of Peru?' }],
                search_domain_filter: ['wikipedia.org', 'britannica.com'],
                max_tokens: 200,
                search_context_size: 'low'
            }
        });
        assert.deepStrictEqual(context.sent, [{ data: { output: 'Lima[1]' }, port: 'out' }]);
    });

    it('leaves values that already have the right type and drops empty optional fields', function() {
        const args = lib.coerceArguments({
            messages: [{ role: 'user', content: 'Hi' }],
            max_tokens: 50,
            search_domain_filter: ''
        }, ASK_SCHEMA, { CancelError });

        assert.deepStrictEqual(args, { messages: [{ role: 'user', content: 'Hi' }], max_tokens: 50 });
    });

    it('refuses messages that are not a JSON array', function() {
        assert.throws(
            () => lib.coerceArguments({ messages: 'Capital of Peru?' }, ASK_SCHEMA, { CancelError }),
            err => err instanceof CancelError && /messages must be a JSON array/.test(err.message)
        );
    });

    it('waits up to 5 minutes for a tool call, longer than the SDK default of 60 s', async function() {
        await CallTool.receive(makeContext({ messages: '[{"role": "user", "content": "Hi"}]' }));

        const call = sdk.calls.find(item => item.method === 'callTool');
        assert.strictEqual(call.options.timeout, 5 * 60 * 1000);
    });

    it('fails with a retryable error on the rate limit and cancels on other tool errors', async function() {
        sdk.callToolResult = {
            isError: true,
            content: [{ type: 'text', text: 'Perplexity API error: 429 Too Many Requests' }]
        };
        await assert.rejects(
            CallTool.receive(makeContext({ messages: '[]' })),
            err => !(err instanceof CancelError) && /rate limit/.test(err.message)
        );

        sdk.callToolResult = {
            isError: true,
            content: [{ type: 'text', text: 'MCP error -32602: Input validation error' }]
        };
        await assert.rejects(
            CallTool.receive(makeContext({ messages: '[]' })),
            err => err instanceof CancelError && /failed: MCP error -32602/.test(err.message)
        );
    });
});
