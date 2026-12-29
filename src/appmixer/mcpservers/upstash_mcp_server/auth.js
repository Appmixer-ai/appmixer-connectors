'use strict';

// The MCP server answers `initialize` and `tools/list` for any key and only refuses a wrong
// one when a tool is called, so the credentials are checked against the Upstash developer API.
const VALIDATE_URL = 'https://api.upstash.com/v2/redis/databases';

module.exports = {

    type: 'apiKey',

    definition: () => {

        return {
            auth: {
                'UPSTASH_EMAIL': {
                    'type': 'text',
                    'name': 'UPSTASH_EMAIL'
                },
                'UPSTASH_API_KEY': {
                    'type': 'text',
                    'name': 'UPSTASH_API_KEY'
                }
            },

            validate: async (context) => {
                if (!context['UPSTASH_EMAIL'] || !context['UPSTASH_API_KEY']) {
                    throw new Error('Invalid credentials.');
                }
                try {
                    await context.httpRequest({
                        method: 'GET',
                        url: VALIDATE_URL,
                        auth: {
                            username: context['UPSTASH_EMAIL'],
                            password: context['UPSTASH_API_KEY']
                        },
                        timeout: 20000
                    });
                } catch (err) {
                    // Never rethrow the HTTP client's error itself: its config holds the request,
                    // the email and API key (basic auth) among it.
                    const status = err.response?.status;
                    // Upstash's own reason: a plain text body ("Unauthorized") or { error }.
                    const data = err.response?.data;
                    const reason = typeof data === 'string'
                        ? data.trim()
                        : (data?.error?.message || data?.error || data?.message);
                    const reasonText = typeof reason === 'string' && reason ? reason : undefined;
                    if ([401, 403].includes(status)) {
                        // Only InvalidTokenError marks an API key account invalid: the engine does not
                        // read the status in validate. Never for a 429, a 5xx or a network failure.
                        throw new context.InvalidTokenError(reasonText
                            ? `Upstash rejected the email and API key: ${reasonText}`
                            : 'Upstash rejected the email and API key.');
                    }
                    if (status) {
                        throw new Error(`The Upstash API answered HTTP ${status}${reasonText ? `: ${reasonText}` : '.'}`);
                    }
                    throw new Error(`Cannot reach the Upstash API: ${err.code || err.message}`);
                }
            },

            accountNameFromProfileInfo: (context) => {
                const name = context['UPSTASH_EMAIL'];
                if (name.length <= 6) {
                    return name;
                }
                return name.substring(0, 3) + '...' + name.slice(-3);
            }
        };
    }
};
