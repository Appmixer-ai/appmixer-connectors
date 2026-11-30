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
                    if ([401, 403].includes(err.response?.status)) {
                        throw new Error('Upstash rejected the email and API key.');
                    }
                    throw err;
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
