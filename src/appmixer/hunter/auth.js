'use strict';

const lib = require('./lib');

// Hunter API key, sent in the X-API-KEY header so it stays out of URLs.
// https://hunter.io/api-documentation#authentication
// GET /v2/account identifies the key's user; the account is named after their email.
async function getAccount(context) {

    const { data } = await context.httpRequest({
        method: 'GET',
        url: lib.API_URL + '/account',
        headers: { 'X-API-KEY': context.apiKey }
    });
    return data.data;
}

module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            apiKey: {
                type: 'password',
                name: 'API Key',
                tooltip: 'Copy your API key from <a href="https://hunter.io/api-keys" target="_blank">hunter.io/api-keys</a>. Hunter deletes the keys of free accounts left unused for a long time; create a new one there if yours stopped working.'
            }
        },

        accountNameFromProfileInfo: 'email',

        requestProfileInfo: async (context) => {

            const account = await getAccount(context);
            return {
                email: account.email,
                team_id: account.team_id,
                plan_name: account.plan_name
            };
        },

        validate: async (context) => {

            await getAccount(context);
            return true;
        }
    }
};
