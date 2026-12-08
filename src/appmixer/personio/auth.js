'use strict';

const lib = require('./lib');

// Personio has no authorization-code flow for third parties: a company admin creates an API
// credential (client ID + secret) and the connector exchanges it for an access token with the client
// credentials grant (POST /v2/auth/token, https://developer.personio.de/reference/post_v2-auth-token).
// lib.js requests, caches and renews the token.
module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            clientId: {
                type: 'text',
                name: 'Client ID',
                tooltip: 'The Client ID of a Personio API credential. A Personio admin creates one under Settings &gt; Integrations &gt; API credentials (or Marketplace &gt; Connected integrations &gt; Create custom integration). Give it the scopes and the readable employee attributes your flows need. The Personio API is available on the Core Pro plan.'
            },
            clientSecret: {
                type: 'password',
                name: 'Client Secret',
                tooltip: 'The Client Secret of the same API credential, shown once when the credential is created.'
            }
        },

        accountNameFromProfileInfo: 'name',

        requestProfileInfo: async (context) => {

            const { clientId } = lib.credentials(context);
            const id = String(clientId || '');
            const short = id.length > 12 ? id.slice(0, 9) + '...' + id.slice(-4) : id;
            return { name: 'Personio ' + short };
        },

        validate: async (context) => {

            // A fresh token, then one cheap read: proves the credential and its persons scope.
            await lib.getAccessToken(context, { force: true });
            await lib.request(context, { path: '/v2/persons', params: { limit: 1 } });
            return true;
        }
    }
};
