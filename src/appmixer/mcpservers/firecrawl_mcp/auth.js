'use strict';

// The MCP server answers `initialize` and `tools/list` for any key (it also serves keyless
// clients) and only refuses an invalid key at the first tool call, so the key is checked
// against the Firecrawl REST API.
const VALIDATE_URL = 'https://api.firecrawl.dev/v2/team/credit-usage';

module.exports = {

    type: 'apiKey',

    definition: () => {

        return {
            auth: {
                'FIRECRAWL_API_KEY': {
                    'type': 'text',
                    'name': 'FIRECRAWL_API_KEY'
                }
            },

            validate: async (context) => {
                if (!context['FIRECRAWL_API_KEY']) {
                    throw new Error('Invalid credentials.');
                }
                try {
                    await context.httpRequest({
                        method: 'GET',
                        url: VALIDATE_URL,
                        headers: { 'Authorization': `Bearer ${context['FIRECRAWL_API_KEY']}` },
                        timeout: 20000
                    });
                } catch (err) {
                    if ([401, 403].includes(err.response?.status)) {
                        throw new Error('Firecrawl rejected the API key.');
                    }
                    throw err;
                }
            },

            accountNameFromProfileInfo: (context) => {
                const name = context['FIRECRAWL_API_KEY'];
                return name.substring(0, 3) + '...' + name.slice(-3);
            }
        };
    }
};
