'use strict';

/**
 * The reason in a server answer that the MCP client quotes in its error message, e.g.
 * 'Streamable HTTP error: Error POSTing to endpoint: {"jsonrpc":"2.0","error":{"code":-32600,
 * "message":"Unauthorized: No credentials provided"},"id":null}'.
 * @param {string} message
 * @returns {string|undefined}
 */
const serverReason = message => {

    const start = message.indexOf('{');
    if (start === -1) {
        return undefined;
    }
    try {
        const body = JSON.parse(message.slice(start));
        return body.error?.message || body.message;
    } catch (err) {
        return undefined;
    }
};

/**
 * The message of a failed validate call, built from the status and the server's reason only,
 * and whether the server rejected the access key (HTTP 401/403).
 * lib.describeError has already turned a 401/403 into "Lara Translate rejected ..." and a
 * network failure into "Cannot reach ...".
 * @param {Error} err
 * @returns {{ message: string, rejected: boolean }}
 */
const describeValidateError = err => {

    const message = err?.message || String(err);
    const reason = serverReason(message);
    if (/^Lara Translate rejected/.test(message)) {
        return {
            message: `Lara Translate rejected the access key ID and secret${reason ? `: ${reason}` : '.'}`,
            rejected: true
        };
    }
    if (/^Cannot reach/.test(message)) {
        return { message, rejected: false };
    }
    // StreamableHTTPError carries the HTTP status as `code`.
    if (/Streamable HTTP error/.test(message) && Number.isInteger(err.code)) {
        return {
            message: `The Lara Translate MCP server answered HTTP ${err.code}${reason ? `: ${reason}` : '.'}`,
            rejected: [401, 403].includes(err.code)
        };
    }
    // Timeouts and broken answers: the MCP client's message.
    return { message: `Cannot reach the Lara Translate MCP server: ${message}`, rejected: false };
};

// The text of list_languages' isError result when Lara does not accept the access key: "Lara
// Translate did not accept the credentials. Reconnect the Lara Translate connector (or check the
// access key) and try again." Any other tool error (a rate limit, a Lara outage) is not a
// rejected key.
const REJECTED_CREDENTIALS = /did not accept the credentials/i;

module.exports = {

    type: 'apiKey',

    definition: () => {

        return {
            auth: {
                'LARA_ACCESS_KEY_ID': {
                    'type': 'text',
                    'name': 'LARA_ACCESS_KEY_ID'
                },
                'LARA_ACCESS_KEY_SECRET': {
                    'type': 'text',
                    'name': 'LARA_ACCESS_KEY_SECRET'
                }
            },

            validate: async (context) => {
                if (!context['LARA_ACCESS_KEY_ID'] || !context['LARA_ACCESS_KEY_SECRET']) {
                    throw new Error('Invalid credentials.');
                }
                // The MCP server answers initialize and tools/list for any access key and only
                // refuses a wrong one when a tool is called, so validate calls a cheap tool.
                // lib.js is loaded here, not at the top, so that the MCP SDK is needed only
                // when an account is being connected.
                const lib = require('./lib');
                let result;
                try {
                    result = await lib.mcpCall(context, {
                        LARA_ACCESS_KEY_ID: context['LARA_ACCESS_KEY_ID'],
                        LARA_ACCESS_KEY_SECRET: context['LARA_ACCESS_KEY_SECRET']
                    }, 'callTool', [{ name: 'list_languages', arguments: {} }]);
                } catch (err) {
                    // Never pass the caught error on as is: an HTTP or SDK error may hold the
                    // request and its headers, the access key among them. Build a new one from
                    // the status and the server's reason only.
                    // Only InvalidTokenError marks an API key account invalid: the engine does
                    // not read the status in validate. Never for a 429, a 5xx or a network failure.
                    const { message, rejected } = describeValidateError(err);
                    throw rejected ? new context.InvalidTokenError(message) : new Error(message);
                }
                if (result?.isError) {
                    // Lara's own reason, e.g. "Lara Translate did not accept the credentials.
                    // Reconnect the Lara Translate connector (or check the access key) and try again."
                    const text = result.content?.[0]?.text;
                    if (text && REJECTED_CREDENTIALS.test(text)) {
                        throw new context.InvalidTokenError(text);
                    }
                    throw new Error(text || 'Lara Translate rejected the access key ID and secret.');
                }
            },

            accountNameFromProfileInfo: (context) => {
                const name = context['LARA_ACCESS_KEY_ID'];
                return name.substring(0, 3) + '...' + name.slice(-3);
            }
        };
    }
};
