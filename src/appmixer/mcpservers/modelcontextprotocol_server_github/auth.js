'use strict';

// Same URL as in lib.js. Kept here as well so that auth.js does not load the MCP SDK.
const MCP_URL = 'https://api.githubcopilot.com/mcp/';

module.exports = {

    type: 'apiKey',

    definition: () => {

        return {
            auth: {
                'GITHUB_PERSONAL_ACCESS_TOKEN': {
                    'type': 'text',
                    'name': 'GITHUB_PERSONAL_ACCESS_TOKEN'
                }
            },

            validate: async (context) => {
                if (!context['GITHUB_PERSONAL_ACCESS_TOKEN']) {
                    throw new Error('Invalid credentials.');
                }
                // Ask the MCP server itself, so credentials it rejects fail when the account is
                // connected and not at the first tool call.
                try {
                    await context.httpRequest({
                        method: 'POST',
                        url: MCP_URL,
                        headers: {
                            'Authorization': `Bearer ${context['GITHUB_PERSONAL_ACCESS_TOKEN']}`,
                            'Content-Type': 'application/json',
                            'Accept': 'application/json, text/event-stream'
                        },
                        data: {
                            jsonrpc: '2.0',
                            id: 1,
                            method: 'initialize',
                            params: {
                                protocolVersion: '2025-06-18',
                                capabilities: {},
                                clientInfo: { name: 'appmixer', version: '1.0.0' }
                            }
                        },
                        timeout: 20000
                    });
                } catch (err) {
                    // Never rethrow the HTTP client's error itself: its config holds the request
                    // headers, the Authorization header with the token among them.
                    const status = err.response?.status;
                    // GitHub's own reason. The MCP server answers in plain text, e.g.
                    // "unauthorized: token authentication failed".
                    const data = err.response?.data;
                    const reason = (typeof data === 'string' ? data : data?.error?.message || data?.message || '')
                        .trim().slice(0, 500);
                    if ([401, 403].includes(status)) {
                        // Only InvalidTokenError marks an API key account invalid: the engine does not
                        // read the status in validate. Never for a 429, a 5xx or a network failure.
                        throw new context.InvalidTokenError(reason
                            ? `GitHub rejected the personal access token: ${reason}`
                            : 'GitHub rejected the personal access token.');
                    }
                    if (status) {
                        throw new Error(`The GitHub MCP server answered HTTP ${status}${reason ? `: ${reason}` : '.'}`);
                    }
                    throw new Error(`Cannot reach the GitHub MCP server: ${err.code || err.message}`);
                }
            },

            accountNameFromProfileInfo: (context) => {
                const name = context['GITHUB_PERSONAL_ACCESS_TOKEN'];
                return name.substring(0, 3) + '...' + name.slice(-3);
            }
        };
    }
};
