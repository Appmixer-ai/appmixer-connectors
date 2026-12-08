'use strict';

const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

// How long one MCP request may take. The SDK default is 60 s, which cuts slow tools off.
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * The MCP server URL from the component's URL property.
 * @param {string} url
 * @param {object} context
 * @returns {URL}
 */
const parseUrl = (url, context) => {

    let parsed;
    try {
        parsed = new URL(url);
    } catch (err) {
        throw new context.CancelError('URL must be the full address of the MCP server, for example https://example.com/mcp.');
    }
    if (!['https:', 'http:'].includes(parsed.protocol)) {
        throw new context.CancelError('URL must start with https:// or http://.');
    }
    return parsed;
};

/**
 * The request headers from the component's Request headers property: a JSON object (text) or an
 * object. The values usually hold a credential, so no message ever repeats them.
 * @param {string|object} headers
 * @param {object} context
 * @returns {object|undefined}
 */
const parseHeaders = (headers, context) => {

    if (!headers) {
        return undefined;
    }
    let parsed = headers;
    if (typeof headers === 'string') {
        try {
            parsed = JSON.parse(headers);
        } catch (err) {
            // The parser's message may quote the text, i.e. a header value.
            throw new context.CancelError('Request headers are not valid JSON. Enter a JSON object, '
                + 'for example {"Authorization": "Bearer <token>"}.');
        }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new context.CancelError('Request headers must be a JSON object, for example {"Authorization": "Bearer <token>"}.');
    }
    return parsed;
};

/**
 * Turn an error of the MCP client into one a user can act on. Messages name only the origin of
 * the URL: its path or query may hold a key, the headers a credential.
 * - The server refused the request (HTTP 401/403) or has no MCP endpoint at the URL (HTTP 404):
 *   CancelError, retrying cannot help.
 * - Node's fetch could not connect ("fetch failed"): name the network cause, which fetch hides
 *   in err.cause.
 * Other errors (timeouts, HTTP 5xx, broken responses) pass unchanged and the engine retries them.
 * @param {object} context
 * @param {Error} err
 * @param {URL} url
 * @returns {Error}
 */
const describeError = (context, err, url) => {

    // StreamableHTTPError carries the HTTP status as `code` and says so in its message.
    if ([401, 403, 404].includes(err?.code) && /Streamable HTTP error/.test(err.message)) {
        const CancelError = context.CancelError || Error;
        const hint = err.code === 404 ? 'Check the URL.' : 'Check the request headers.';
        return new CancelError(`The MCP server at ${url.origin} refused the request (HTTP ${err.code}). ${hint} ${err.message}`);
    }
    if (err?.message === 'fetch failed' && err.cause) {
        return new Error(`Cannot reach the MCP server at ${url.origin}: ${err.cause.code || err.cause.message}`);
    }
    return err;
};

/**
 * Connect to the MCP server, run `fn` and close the connection, also when connect() or `fn`
 * fails. `fn` gets `call(method, args)`, so several requests (listTools, then callTool) share one
 * connection.
 * @param {object} context
 * @param {{ url: string, headers: (string|object) }} server The URL and Request headers properties.
 * @param {function(function(string, Array): Promise<object>): Promise<*>} fn
 * @returns {Promise<*>}
 */
const withClient = async (context, { url, headers }, fn) => {

    const serverUrl = parseUrl(url, context);
    const requestHeaders = parseHeaders(headers, context);
    const clientName = `mcp-client:${context.flowId}:${context.componentId}:${Math.random().toString(36).substring(7)}`;
    const client = new Client({ name: clientName, version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(serverUrl, {
        requestInit: { headers: requestHeaders }
    });

    const call = (method, args = []) => {
        // Request options are the last parameter: callTool(params, resultSchema, options),
        // listTools(params, options).
        const options = { timeout: REQUEST_TIMEOUT_MS };
        const callArgs = method === 'callTool' ? [args[0], undefined, options] : [args[0], options];
        return client[method].apply(client, callArgs);
    };

    try {
        await client.connect(transport);
        return await fn(call);
    } catch (err) {
        throw describeError(context, err, serverUrl);
    } finally {
        // Also closes the transport when connect() itself failed. Closing aborts every request
        // and stream still open, e.g. a call that timed out.
        await client.close();
    }
};

module.exports = {

    REQUEST_TIMEOUT_MS,

    /**
     * Convert Call Tool inputs to the types of the tool's input schema. The inspector
     * offers a text field for array and object parameters, so their values arrive as
     * strings, which servers reject ("Expected array, received string").
     * - array: a JSON array; for an array of strings also a comma- or newline-separated list
     * - object: a JSON object
     * - number, integer: a number; boolean: "true" or "false"
     * An empty string for such a parameter means the field was left empty and is dropped.
     * @param {object} args Call Tool inputs.
     * @param {object} inputSchema The tool's input schema (from listTools).
     * @param {object} context
     * @returns {object}
     */
    coerceArguments(args, inputSchema, context) {

        const properties = inputSchema?.properties || {};
        const coerced = {};
        Object.entries(args || {}).forEach(([name, value]) => {
            const schema = properties[name] || {};
            if (typeof value !== 'string' || !['array', 'object', 'number', 'integer', 'boolean'].includes(schema.type)) {
                coerced[name] = value;
                return;
            }
            const text = value.trim();
            if (text === '') {
                return;
            }
            if (schema.type === 'number' || schema.type === 'integer') {
                const number = Number(text);
                if (Number.isNaN(number)) {
                    throw new context.CancelError(`${name} must be a number, got "${text}".`);
                }
                coerced[name] = number;
                return;
            }
            if (schema.type === 'boolean') {
                if (text !== 'true' && text !== 'false') {
                    throw new context.CancelError(`${name} must be true or false, got "${text}".`);
                }
                coerced[name] = text === 'true';
                return;
            }
            let parsed;
            try {
                parsed = JSON.parse(text);
            } catch (err) {
                parsed = undefined;
            }
            if (schema.type === 'array') {
                if (Array.isArray(parsed)) {
                    coerced[name] = parsed;
                } else if ((schema.items?.type || 'string') === 'string') {
                    coerced[name] = text.split(/[\n,]/).map(item => item.trim()).filter(item => item.length > 0);
                } else {
                    throw new context.CancelError(`${name} must be a JSON array.`);
                }
                return;
            }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                throw new context.CancelError(`${name} must be a JSON object.`);
            }
            coerced[name] = parsed;
        });
        return coerced;
    },

    /**
     * Whether a tool error is a rate limit (HTTP 429), which is worth retrying.
     * Servers report it as a tool result with isError, not as an HTTP error.
     * @param {string} text The tool result text.
     * @returns {boolean}
     */
    isRateLimited(text) {

        return /\b429\b|rate limit/i.test(text || '');
    },

    /**
     * The origin of the URL property, for messages (never the full URL: its path or query may
     * hold a key).
     * @param {string} url
     * @returns {string}
     */
    originOf(url) {

        try {
            return new URL(url).origin;
        } catch (err) {
            return 'the URL';
        }
    },

    describeError,

    withClient,

    /**
     * Call a method of the MCP server (listTools, callTool).
     * @param {object} context
     * @param {string} url The URL property.
     * @param {string|object} headers The Request headers property.
     * @param {string} method MCP client method.
     * @param {Array} args Arguments of the method.
     * @returns {Promise<object>}
     */
    mcpCall: (context, url, headers, method, args) => withClient(context, { url, headers }, call => call(method, args))
};
