'use strict';

module.exports = {

    type: 'apiKey',

    definition: () => {

        return {
            auth: {
                'CIRCLECI_TOKEN': {
                    'type': 'text',
                    'name': 'CIRCLECI_TOKEN',
                    'tooltip': 'A CircleCI personal API token. CircleCI cloud only: the remote MCP server does not work with a self-hosted CircleCI Server.'
                }
            },

            validate: async (context) => {
                if (!context['CIRCLECI_TOKEN']) {
                    throw new Error('Invalid credentials.');
                }
                // An account connected before 3.0.0 may carry the base URL of a self-hosted
                // CircleCI Server. Its token must not be sent to CircleCI cloud.
                const baseUrl = (context['CIRCLECI_BASE_URL'] || '').trim().replace(/\/+$/, '');
                if (baseUrl && baseUrl !== 'https://circleci.com') {
                    throw new Error('The CircleCI MCP server supports CircleCI cloud only; this account is set to ' + baseUrl + '.');
                }
                // GET /me needs a valid personal token: a wrong one is answered 401 "Invalid token
                // provided." (the MCP server answers it the same way).
                let data;
                try {
                    ({ data } = await context.httpRequest.get('https://circleci.com/api/v2/me', {
                        headers: {
                            'Circle-Token': context['CIRCLECI_TOKEN']
                        },
                        timeout: 20000
                    }));
                } catch (err) {
                    // Never rethrow the HTTP client's error itself: its config holds the request
                    // headers, the Circle-Token header with the token among them.
                    const status = err.response?.status;
                    // CircleCI's own reason: plain text ("Invalid token provided.") or { message };
                    // not an HTML error page.
                    const body = err.response?.data;
                    const reason = typeof body === 'string'
                        ? (body.length <= 300 && !body.includes('<') ? body.trim() : undefined)
                        : body?.message;
                    if ([401, 403].includes(status)) {
                        // Only InvalidTokenError marks an API key account invalid: the engine does not
                        // read the status in validate. Never for a 429, a 5xx or a network failure.
                        throw new context.InvalidTokenError(reason
                            ? `CircleCI rejected the token: ${reason}`
                            : 'CircleCI rejected the token.');
                    }
                    if (status) {
                        throw new Error(`The CircleCI API answered HTTP ${status}${reason ? `: ${reason}` : '.'}`);
                    }
                    throw new Error(`Cannot reach the CircleCI API: ${err.code || err.message}`);
                }
                if (!data?.id) {
                    throw new Error('Invalid credentials.');
                }
            },

            accountNameFromProfileInfo: (context) => {
                const name = context['CIRCLECI_TOKEN'];
                return name.substring(0, 3) + '...' + name.slice(-3);
            }
        };
    }
};
