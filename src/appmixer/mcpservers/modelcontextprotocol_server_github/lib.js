'use strict';

const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

// The official remote MCP server hosted by GitHub. A constant on purpose:
// the URL is never taken from a component input, so the account's credentials
// only ever go to this origin.
const MCP_URL = 'https://api.githubcopilot.com/mcp/';

// How long one MCP request may take. The SDK default is 60 s; a code search or a large
// file can take longer, so every request gets the same generous limit.
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * HTTP headers sent with every request to the MCP server: the account's
 * GitHub personal access token as a Bearer token.
 * @param {object} auth The account's fields (context.auth).
 * @returns {object}
 */
const getHeaders = auth => ({ Authorization: `Bearer ${auth.GITHUB_PERSONAL_ACCESS_TOKEN}` });

/**
 * Turn an error of the MCP client into one a user can act on.
 * - The server refused the token (HTTP 401/403): CancelError, retrying cannot help.
 * - Node's fetch could not connect ("fetch failed"): name the network cause, which fetch hides
 *   in err.cause.
 * Other errors (timeouts, HTTP 5xx, broken responses) pass unchanged and the engine retries them.
 * @param {object} context
 * @param {Error} err
 * @returns {Error}
 */
const describeError = (context, err) => {

    // StreamableHTTPError carries the HTTP status as `code` and says so in its message.
    if ([401, 403].includes(err?.code) && /Streamable HTTP error/.test(err.message)) {
        const CancelError = context.CancelError || Error;
        return new CancelError(`GitHub rejected the personal access token (HTTP ${err.code}). Reconnect the account with a valid token. ${err.message}`);
    }
    if (err?.message === 'fetch failed' && err.cause) {
        return new Error(`Cannot reach the GitHub MCP server: ${err.cause.code || err.cause.message}`);
    }
    return err;
};

/**
 * Connect to the remote MCP server, run `fn` and close the connection, also when connect() or
 * `fn` fails. `fn` gets `call(method, args)`, so several requests (listTools, then callTool) share
 * one connection.
 * @param {object} context
 * @param {object} auth The account's fields (context.auth).
 * @param {function(function(string, Array): Promise<object>): Promise<*>} fn
 * @returns {Promise<*>}
 */
const withClient = async (context, auth, fn) => {

    const clientName = `mcp-client:${context.flowId}:${context.componentId}:${Math.random().toString(36).substring(7)}`;
    const client = new Client({ name: clientName, version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
        requestInit: { headers: getHeaders(auth) }
    });
    const debug = context.config?.DEBUG === 'true';

    const call = async (method, args = []) => {
        if (debug) {
            // The headers hold the credentials, so they are never logged.
            await context.log({ step: 'calling-mcp-client', url: MCP_URL, method, args, clientName });
        }
        // Request options are the last parameter: callTool(params, resultSchema, options),
        // listTools(params, options).
        const options = { timeout: REQUEST_TIMEOUT_MS };
        const callArgs = method === 'callTool' ? [args[0], undefined, options] : [args[0], options];
        const result = await client[method].apply(client, callArgs);
        if (debug) {
            await context.log({ step: 'called-mcp-client', result, clientName });
        }
        return result;
    };

    try {
        await client.connect(transport);
        return await fn(call);
    } catch (err) {
        throw describeError(context, err);
    } finally {
        // Also closes the transport when connect() itself failed. Closing aborts every request
        // and stream still open, e.g. a call that timed out.
        await client.close();
    }
};

module.exports = {

    MCP_URL,

    REQUEST_TIMEOUT_MS,

    getHeaders,

    /**
     * The text of a tool result. The GitHub server may answer in several parts: get_file_contents
     * sends a one-line summary and then the file itself as an embedded resource. Every part is
     * kept, in order; a result with a single text part is returned as it is.
     * @param {object} result The callTool result.
     * @returns {string}
     */
    resultToText(result) {

        const parts = (result?.content || []).map(item => {
            if (item?.type === 'text') {
                return item.text;
            }
            if (item?.type === 'resource') {
                // Text resources carry `text`; binary ones only a base64 `blob`, which is not sent on.
                return typeof item.resource?.text === 'string' ? item.resource.text : item.resource?.uri;
            }
            if (item?.type === 'resource_link') {
                return item.uri;
            }
            return undefined;
        }).filter(part => typeof part === 'string' && part.length > 0);

        return parts.join('\n');
    },

    /**
     * Convert Call Tool inputs to the types of the tool's input schema. The inspector
     * offers a text field for array, object and number parameters, so their values
     * arrive as strings, which the server rejects ("parameter fields could not be coerced
     * to []string, is string").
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
                    throw new context.CancelError(`${name} must be a JSON array, for example [{...}].`);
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
     * Whether a tool error is GitHub's rate limit (HTTP 429, "API rate limit exceeded",
     * "secondary rate limit"), which is worth retrying. The server reports it as a tool result
     * with isError, not as an HTTP error.
     * @param {string} text The tool result text.
     * @returns {boolean}
     */
    isRateLimited(text) {

        return /\b429\b|rate limit/i.test(text || '');
    },

    /**
     * Normalize multiselect input (array or string) to array format.
     * Strings are treated as single values or comma-separated lists.
     * @param {string|string[]} input
     * @param {object} context
     * @param {string} fieldName
     * @returns {string[]}
     */
    normalizeMultiselectInput(input, context, fieldName) {

        if (Array.isArray(input)) {
            return input;
        } else if (typeof input === 'string') {
            // Handle single string value or comma-separated string
            return input.split(',').map(item => item.trim()).filter(item => item.length > 0);
        } else {
            throw new context.CancelError(`${fieldName} must be a string or an array`);
        }
    },

    describeError,

    withClient,

    /**
     * Call a method of the remote MCP server (listTools, callTool).
     * @param {object} context
     * @param {object} auth The account's fields (context.auth).
     * @param {string} method MCP client method.
     * @param {Array} args Arguments of the method.
     * @returns {Promise<object>}
     */
    mcpCall: (context, auth, method, args) => withClient(context, auth, call => call(method, args))
};
