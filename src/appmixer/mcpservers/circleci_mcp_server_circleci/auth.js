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
                let data;
                try {
                    ({ data } = await context.httpRequest.get('https://circleci.com/api/v2/me', {
                        headers: {
                            'Circle-Token': context['CIRCLECI_TOKEN']
                        },
                        timeout: 20000
                    }));
                } catch (err) {
                    if ([401, 403].includes(err.response?.status)) {
                        throw new Error('CircleCI rejected the token.');
                    }
                    throw err;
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
