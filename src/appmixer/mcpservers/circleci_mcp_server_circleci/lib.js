'use strict';

const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

// The official remote MCP server hosted by CircleCI. A constant on purpose:
// the URL is never taken from a component input, so the account's credentials
// only ever go to this origin.
const MCP_URL = 'https://mcp.circleci.com/v1/mcp';

// How long one MCP request may take. The SDK default is 60 s; job logs, failure reports and
// usage exports of large projects can take longer.
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * HTTP headers sent with every request to the MCP server: the account's
 * CircleCI personal API token as a Bearer token.
 *
 * The remote server is CircleCI cloud only. An account that still carries a
 * base URL of a self-hosted CircleCI Server is refused, so that its token is
 * never sent to the cloud server.
 * @param {object} auth The account's fields (context.auth).
 * @param {object} [context] For its CancelError: a refused account is not retried.
 * @returns {object}
 */
const getHeaders = (auth, context) => {
    const baseUrl = (auth.CIRCLECI_BASE_URL || '').trim().replace(/\/+$/, '');
    if (baseUrl && baseUrl !== 'https://circleci.com') {
        const CancelError = context?.CancelError || Error;
        throw new CancelError('The CircleCI MCP server supports CircleCI cloud only; this account is set to ' + baseUrl + '.');
    }
    return { Authorization: `Bearer ${auth.CIRCLECI_TOKEN}` };
};

/**
 * The type of a parameter of a tool's input schema. CircleCI declares optional parameters
 * as a list such as ["null", "integer"]; the type is the one that is not "null".
 * @param {object} schema The parameter's schema.
 * @returns {string|undefined}
 */
const schemaType = schema => {
    const type = schema?.type;
    return Array.isArray(type) ? type.find(item => item !== 'null') : type;
};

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
        return new CancelError(`CircleCI rejected the API token (HTTP ${err.code}). Reconnect the account with a valid personal API token. ${err.message}`);
    }
    if (err?.message === 'fetch failed' && err.cause) {
        return new Error(`Cannot reach the CircleCI MCP server: ${err.cause.code || err.cause.message}`);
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
        requestInit: { headers: getHeaders(auth, context) }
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

    schemaType,

    /**
     * Convert Call Tool inputs to the types of the tool's input schema. The inspector
     * offers a text field for array, object and number parameters, so their values
     * arrive as strings, which the server rejects ("has type "string", want "integer"").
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
            const type = schemaType(schema);
            if (typeof value !== 'string' || !['array', 'object', 'number', 'integer', 'boolean'].includes(type)) {
                coerced[name] = value;
                return;
            }
            const text = value.trim();
            if (text === '') {
                return;
            }
            if (type === 'number' || type === 'integer') {
                const number = Number(text);
                if (Number.isNaN(number)) {
                    throw new context.CancelError(`${name} must be a number, got "${text}".`);
                }
                coerced[name] = number;
                return;
            }
            if (type === 'boolean') {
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
            if (type === 'array') {
                if (Array.isArray(parsed)) {
                    coerced[name] = parsed;
                } else if ((schemaType(schema.items) || 'string') === 'string') {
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
     * The server reports a failed CircleCI API call as a tool result with isError, not as an
     * HTTP error.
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
