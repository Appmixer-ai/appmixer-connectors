'use strict';

// Same URL as in lib.js. Kept here as well so that auth.js does not load the MCP SDK.
const MCP_URL = 'https://mcp.octagonagents.com/mcp';

module.exports = {

    type: 'apiKey',

    definition: () => {

        return {
            auth: {
                'OCTAGON_API_KEY': {
                    'type': 'text',
                    'name': 'OCTAGON_API_KEY'
                }
            },

            validate: async (context) => {
                if (!context['OCTAGON_API_KEY']) {
                    throw new Error('Invalid credentials.');
                }
                // Ask the MCP server itself, so a key it rejects fails when the account is
                // connected and not at the first tool call.
                try {
                    await context.httpRequest({
                        method: 'POST',
                        url: MCP_URL,
                        headers: {
                            'Authorization': `Bearer ${context['OCTAGON_API_KEY']}`,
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
                        throw new Error('Octagon rejected the API key.');
                    }
                    throw err;
                }
            },

            accountNameFromProfileInfo: (context) => {
                const name = context['OCTAGON_API_KEY'];
                return name.substring(0, 3) + '...' + name.slice(-3);
            }
        };
    }
};
