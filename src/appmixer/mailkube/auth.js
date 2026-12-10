'use strict';

const lib = require('./lib');

// Mailkube API key authentication: "Authorization: Bearer mk_...". A key belongs to one
// sending domain. GET /api-keys/me identifies it and sends nothing.
// https://docs.mailkube.com/api-reference/authentication
const getKey = async (context) => {

    try {
        const { data } = await lib.request(context, { path: '/api-keys/me' });
        return data;
    } catch (error) {
        // 403 invalid_api_key also covers a suspended key and a domain that cannot send.
        // Any other error keeps its message, so an outage is not reported as a bad key.
        if (error.status === 403 && error.code === 'invalid_api_key') {
            throw new Error('Mailkube rejected the API key (invalid_api_key). Check the key, that its sending domain is verified, and its source-IP allowlist.');
        }
        throw error;
    }
};

module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            apiKey: {
                type: 'password',
                name: 'API Key',
                tooltip: 'Create an API key in Mailkube under <a href="https://app.mailkube.com/domain/credentials#api" target="_blank">Domain → Credentials → API</a>. A key with a source-IP allowlist must allow the addresses your workflows run from.'
            }
        },

        accountNameFromProfileInfo: 'account',

        requestProfileInfo: async (context) => {

            const key = await getKey(context);
            return {
                account: `${key.name} (${key.domain.name})`,
                keyId: key.key_id,
                domain: key.domain.name
            };
        },

        validate: async (context) => {

            await getKey(context);
            return true;
        }
    }
};
