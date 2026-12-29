'use strict';

const lib = require('./lib');

// Postmark authenticates with token headers, no OAuth.
// The Server Token (X-Postmark-Server-Token) belongs to one Postmark server and covers sending,
// templates, bounces, messages, message streams, suppressions and webhooks: everything the
// components do. The Account Token (X-Postmark-Account-Token) is optional and only used by
// Make API Call, for the account-level endpoints (servers, domains, sender signatures).
// https://postmarkapp.com/developer/api/overview#authentication
async function getServer(context) {

    const { data } = await context.httpRequest({
        method: 'GET',
        url: lib.API_BASE_URL + '/server',
        headers: {
            'Accept': 'application/json',
            'X-Postmark-Server-Token': context.serverToken
        }
    });
    return data;
}

module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            serverToken: {
                type: 'password',
                name: 'Server API Token',
                tooltip: 'In Postmark open your server, then the <b>API Tokens</b> tab, and copy a Server API token. One account is one Postmark server. See <a href="https://postmarkapp.com/developer/api/overview#authentication" target="_blank">Authentication</a>.'
            },
            accountToken: {
                type: 'password',
                name: 'Account API Token',
                tooltip: 'Optional. Found under <b>Account</b> &gt; <b>API Tokens</b> (account owners and admins only). Used only by Make API Call, for account-level endpoints such as servers, domains and sender signatures.'
            }
        },

        accountNameFromProfileInfo: 'name',

        requestProfileInfo: async (context) => {

            const server = await getServer(context);
            return { id: server.ID, name: server.Name };
        },

        validate: async (context) => {

            await getServer(context);
            return true;
        }
    }
};
