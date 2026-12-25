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
                    // Never rethrow the HTTP client's error itself: its config holds the request
                    // headers, the Authorization header with the API key among them.
                    const status = err.response?.status;
                    // Firecrawl's own reason, e.g. "Unauthorized: Invalid token".
                    const data = err.response?.data;
                    const reason = typeof data?.error === 'string' ? data.error : data?.error?.message;
                    if ([401, 403].includes(status)) {
                        // Only InvalidTokenError marks an API key account invalid: the engine does not
                        // read the status in validate. Never for a 429, a 5xx or a network failure.
                        throw new context.InvalidTokenError(reason
                            ? `Firecrawl rejected the API key: ${reason}`
                            : 'Firecrawl rejected the API key.');
                    }
                    if (status) {
                        throw new Error(`The Firecrawl API answered HTTP ${status}${reason ? `: ${reason}` : '.'}`);
                    }
                    throw new Error(`Cannot reach the Firecrawl API: ${err.code || err.message}`);
                }
            },

            accountNameFromProfileInfo: (context) => {
                const name = context['FIRECRAWL_API_KEY'];
                return name.substring(0, 3) + '...' + name.slice(-3);
            }
        };
    }
};
