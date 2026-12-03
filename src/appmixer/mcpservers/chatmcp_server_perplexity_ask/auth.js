'use strict';

// Same URL as in lib.js. Kept here as well so that auth.js does not load the MCP SDK.
const MCP_URL = 'https://api.perplexity.ai/mcp';

module.exports = {

    type: 'apiKey',

    definition: () => {

        return {
            auth: {
                'PERPLEXITY_API_KEY': {
                    'type': 'text',
                    'name': 'PERPLEXITY_API_KEY'
                }
            },

            validate: async (context) => {
                if (!context['PERPLEXITY_API_KEY']) {
                    throw new Error('Credentials required.');
                }
                // Ask the MCP server itself, so credentials it rejects fail when the account is
                // connected and not at the first tool call.
                try {
                    await context.httpRequest({
                        method: 'POST',
                        url: MCP_URL,
                        headers: {
                            'Authorization': `Bearer ${context['PERPLEXITY_API_KEY']}`,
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
                    if ([401, 403].includes(err.response?.status)) {
                        // Perplexity's own reason, e.g. "Invalid API key provided. Ensure your
                        // API key is correct and active."
                        const reason = err.response.data?.error?.message;
                        throw new Error(reason
                            ? `Perplexity rejected the API key: ${reason}`
                            : 'Perplexity rejected the API key.');
                    }
                    throw err;
                }
            },

            accountNameFromProfileInfo: (context) => {
                const name = context['PERPLEXITY_API_KEY'];
                return name.substring(0, 3) + '...' + name.slice(-3);
            }
        };
    }
};
