'use strict';

const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

// The official remote MCP server hosted by GitHub. A constant on purpose:
// the URL is never taken from a component input, so the account's credentials
// only ever go to this origin.
const MCP_URL = 'https://api.githubcopilot.com/mcp/';

/**
 * HTTP headers sent with every request to the MCP server: the account's
 * GitHub personal access token as a Bearer token.
 * @param {object} auth The account's fields (context.auth).
 * @returns {object}
 */
const getHeaders = auth => ({ Authorization: `Bearer ${auth.GITHUB_PERSONAL_ACCESS_TOKEN}` });

module.exports = {

    MCP_URL,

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

    /**
     * Call a method of the remote MCP server (listTools, callTool).
     * @param {object} context
     * @param {object} auth The account's fields (context.auth).
     * @param {string} method MCP client method.
     * @param {Array} args Arguments of the method.
     * @returns {Promise<object>}
     */
    mcpCall: async (context, auth, method, args) => {

        const clientName = `mcp-client:${context.flowId}:${context.componentId}:${Math.random().toString(36).substring(7)}`;
        const client = new Client({ name: clientName, version: '1.0.0' });
        const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
            requestInit: { headers: getHeaders(auth) }
        });
        const debug = context.config?.DEBUG === 'true';

        let result;
        try {
            await client.connect(transport);
            if (debug) {
                // The headers hold the credentials, so they are never logged.
                await context.log({ step: 'calling-mcp-client', url: MCP_URL, method, args, clientName });
            }
            result = await client[method].apply(client, args);
            if (debug) {
                await context.log({ step: 'called-mcp-client', result, clientName });
            }
        } finally {
            // Also closes the transport when connect() itself failed.
            await client.close();
        }

        return result;
    }
};
