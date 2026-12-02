'use strict';

const lib = require('./lib');

// Sympa Generic API: https://documenter.getpostman.com/view/33639379/2sA3kXG1vX
// One global host, https://api.sympahr.net/api, with HTTP Basic auth: the API key is the
// username and the API secret the password. Sympa issues the key and secret per customer and
// attaches the interfaces the key may use; the credentials alone identify the tenant.
// There is no profile endpoint, so the account is named after the masked API key.

module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            apiKey: {
                type: 'text',
                name: 'API Key',
                tooltip: 'The API key Sympa assigned to your integration. Sympa issues API keys and secrets on request (your Sympa contact, or partners@sympa.com for partners).'
            },
            apiSecret: {
                type: 'password',
                name: 'API Secret',
                tooltip: 'The API secret that belongs to the API key.'
            }
        },

        accountNameFromProfileInfo: 'name',

        requestProfileInfo: async (context) => {

            return { name: `Sympa (${lib.maskKey(context.apiKey)})` };
        },

        // The service document lists the interfaces of the key; 200 proves the credentials.
        validate: async (context) => {

            try {
                await context.httpRequest({
                    method: 'GET',
                    url: lib.API_BASE_URL,
                    headers: lib.authHeaders(context)
                });
            } catch (err) {
                const status = err.response && err.response.status;
                if (status === 401 || status === 403) {
                    throw new Error(`Sympa rejected the API key and secret (${status}). Check both values.`);
                }
                throw err;
            }
            return true;
        }
    }
};
