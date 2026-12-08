'use strict';
/* eslint-disable no-underscore-dangle */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

// Every stdio MCP connector's lib.js logs the StdioClientTransport params when DEBUG is on.
// The params env is the account's auth (API keys, tokens, passwords): it must never reach the flow log.
// Connectors that call the vendor's remote MCP server send the auth in HTTP headers instead; the same
// holds for them, and the URL they call is a fixed https one.

const MCP_DIR = path.join(__dirname, '../../src/appmixer/mcpservers');
const SECRET = 'super-secret-token-value-3001';

const allLibs = fs.readdirSync(MCP_DIR)
    .map(name => path.join(MCP_DIR, name, 'lib.js'))
    .filter(file => fs.existsSync(file));
const stdioLibs = allLibs.filter(file => fs.readFileSync(file, 'utf8').includes('StdioClientTransport'));
// Remote connectors with a fixed vendor URL: mcpCall(context, auth, method, args). The generic
// streamable_http_mcp takes the URL and headers from the user, so it has five parameters.
const remoteLibs = allLibs.filter(file => {
    const source = fs.readFileSync(file, 'utf8');
    return source.includes('StreamableHTTPClientTransport') && !/mcpCall: (async )?\(context, url, headers,/.test(source);
});

// Fakes for the MCP SDK and pidusage, so lib.js can run without the connectors' node_modules.
const stubs = {
    '@modelcontextprotocol/sdk/client/index.js': {
        Client: class {
            async connect() {}
            async listTools() { return { tools: [] }; }
            async close() {}
        }
    },
    '@modelcontextprotocol/sdk/client/stdio.js': {
        StdioClientTransport: class {
            constructor(params) {
                this.params = params;
                this._process = { pid: process.pid };
            }
        }
    },
    '@modelcontextprotocol/sdk/client/streamableHttp.js': {
        StreamableHTTPClientTransport: class {
            constructor(url, options) {
                stubs.lastHttpTransport = { url, options };
            }
        }
    },
    pidusage: async () => ({ cpu: 0, memory: 0 })
};

describe('mcpservers lib.js DEBUG logging', function() {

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

    it('finds the MCP connectors', function() {
        const found = stdioLibs.length + remoteLibs.length;
        assert(found >= 21, `expected at least 21 stdio or remote lib.js files, found ${found}`);
    });

    stdioLibs.forEach(file => {
        const connector = path.basename(path.dirname(file));

        it(`${connector}: does not log the account credentials`, async function() {
            delete require.cache[require.resolve(file)];
            const lib = require(file);
            const logs = [];
            const context = {
                flowId: 'flow',
                componentId: 'component',
                config: { DEBUG: 'true' },
                log: async (entry) => { logs.push(entry); }
            };
            const env = { API_KEY: SECRET, AUTH_PASSWORD: SECRET };

            const result = await lib.mcpCall(context, env, 'listTools', []);

            assert.deepStrictEqual(result, { tools: [] });
            const serialized = JSON.stringify(logs);
            assert(!serialized.includes(SECRET), 'a secret from env was written to the log');

            const connecting = logs.find(entry => entry.step === 'connecting-mcp-client');
            assert(connecting, 'connecting-mcp-client step is logged');
            assert.deepStrictEqual(connecting.params.env, { API_KEY: '***', AUTH_PASSWORD: '***' });
            const connected = logs.find(entry => entry.step === 'connected-mcp-client');
            assert(connected, 'connected-mcp-client step is logged');
            assert.deepStrictEqual(connected.params.env, { API_KEY: '***', AUTH_PASSWORD: '***' });
            // The real env still goes to the MCP server process.
            assert.strictEqual(env.API_KEY, SECRET);
        });
    });

    remoteLibs.forEach(file => {
        const connector = path.basename(path.dirname(file));

        it(`${connector}: calls a fixed https URL and does not log the account credentials`, async function() {
            delete require.cache[require.resolve(file)];
            const lib = require(file);
            const logs = [];
            // Whatever auth field the connector reads, it gets the secret. A base URL field
            // (CIRCLECI_BASE_URL, GITLAB_API_URL) stays empty: it is not a credential.
            const auth = new Proxy({ API_KEY: SECRET }, {
                get: (target, key) => (typeof key === 'string' && key !== 'toJSON' && !/URL$/.test(key)
                    ? SECRET
                    : target[key])
            });
            const context = {
                flowId: 'flow',
                componentId: 'component',
                config: { DEBUG: 'true' },
                auth,
                log: async (entry) => { logs.push(entry); }
            };
            stubs.lastHttpTransport = null;

            const result = await lib.mcpCall(context, auth, 'listTools', []);

            assert.deepStrictEqual(result, { tools: [] });
            assert(!JSON.stringify(logs).includes(SECRET), 'a secret from the account was written to the log');
            assert(stubs.lastHttpTransport, 'the Streamable HTTP transport is used');
            assert.strictEqual(new URL(stubs.lastHttpTransport.url).protocol, 'https:');
        });
    });
});
