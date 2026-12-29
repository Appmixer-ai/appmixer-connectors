'use strict';

const lib = require('./lib');

// Mailgun has no OAuth: the API takes HTTP Basic auth with the user "api" and the account's private
// API key (https://documentation.mailgun.com/docs/mailgun/api-reference/mg-auth). Domain sending
// keys only work for /messages, so the private key is asked for. The region picks the API host.
module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            region: {
                type: 'select',
                name: 'Region',
                tooltip: 'Where your Mailgun account is hosted: US (api.mailgun.net) or EU (api.eu.mailgun.net). EU accounts log in at app.eu.mailgun.com.',
                options: [
                    { label: 'US', value: 'us' },
                    { label: 'EU', value: 'eu' }
                ]
            },
            apiKey: {
                type: 'password',
                name: 'Private API Key',
                tooltip: 'Mailgun Dashboard &gt; Account Settings &gt; API Keys: the Private API key (click the eye icon), or a new API key. A domain sending key is not enough, it can only send messages.'
            }
        },

        accountNameFromProfileInfo: 'name',

        requestProfileInfo: async (context) => {

            const { apiKey, region } = lib.credentials(context);
            const key = String(apiKey || '');
            const short = key.length > 12 ? key.slice(0, 6) + '...' + key.slice(-4) : '...';
            return { name: 'Mailgun ' + (region === 'eu' ? 'EU' : 'US') + ' ' + short };
        },

        validate: async (context) => {

            // One cheap read that needs the private key (a sending key gets 401 here).
            await lib.request(context, { path: '/v4/domains', params: { limit: 1 } });
            return true;
        }
    }
};
