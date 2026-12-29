'use strict';

const lib = require('./lib');

// Coda (Superhuman Docs) personal API tokens: https://coda.io/developers/apis/v1 ("Authentication").
// A token is generated under Account settings > API settings > Generate API token and is sent as
// "Authorization: Bearer <token>". It acts with the permissions of the user who created it.

const whoami = async (context) => {

    try {
        const { data } = await context.httpRequest({
            method: 'GET',
            url: lib.API_BASE + '/whoami',
            headers: lib.authHeaders(context)
        });
        return data;
    } catch (err) {
        const status = err.response && err.response.status;
        if (status === 401 || status === 403) {
            throw new Error(
                'Coda rejected the API token (' + status + '). Generate a new token under Account settings > ' +
                'API settings and paste it whole.'
            );
        }
        throw err;
    }
};

module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            apiKey: {
                type: 'password',
                name: 'API Token',
                tooltip: 'In Coda (Superhuman Docs), open Account settings, go to API settings and click Generate API token. The token acts with your permissions.'
            }
        },

        accountNameFromProfileInfo: 'name',

        requestProfileInfo: async (context) => {

            const data = await whoami(context);
            const login = data.loginId ? ' (' + data.loginId + ')' : '';
            return {
                name: (data.name || 'Coda user') + login,
                loginId: data.loginId
            };
        },

        validate: async (context) => {

            await whoami(context);
            return true;
        }
    }
};
