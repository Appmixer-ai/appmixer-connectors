'use strict';

const lib = require('./lib');

// Okta API tokens: https://developer.okta.com/docs/guides/create-an-api-token/main/
// An admin creates the token in the Admin Console under Security > API > Tokens. The token acts
// with the permissions of the admin who created it and is sent as "Authorization: SSWS <token>"
// to the org's own host, https://{domain}/api/v1.
// https://developer.okta.com/docs/reference/core-okta-api/#authentication

const getCurrentUser = async (context) => {

    // lib.oktaOrigin() throws before the request when the domain is not an Okta org domain.
    const url = lib.oktaOrigin(context.domain) + '/api/v1/users/me';
    try {
        return await context.httpRequest({
            method: 'GET',
            url,
            headers: lib.authHeaders(context)
        });
    } catch (err) {
        const status = err.response && err.response.status;
        if (status === 401 || status === 403) {
            throw new Error(
                'Okta rejected the API token (' + status + '). Create a token in the Admin Console under ' +
                'Security > API > Tokens of the same org and paste its value.'
            );
        }
        if (status === 404) {
            throw new Error('No Okta org answers at that domain. Enter the domain of your org, e.g. acme.okta.com.');
        }
        throw err;
    }
};

module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            domain: {
                type: 'text',
                name: 'Okta Domain',
                tooltip: 'The domain of your Okta org, e.g. <b>acme.okta.com</b> (no https://). ' +
                    'Use the Okta domain, not a custom domain and not the Admin Console domain (acme-admin.okta.com).'
            },
            apiToken: {
                type: 'password',
                name: 'API Token',
                tooltip: 'In the Okta Admin Console go to Security > API > Tokens and click Create token. ' +
                    'The value is shown only once. The token acts with the permissions of the admin who created it.'
            }
        },

        accountNameFromProfileInfo: 'name',

        requestProfileInfo: async (context) => {

            const { data } = await getCurrentUser(context);
            const login = (data && data.profile && data.profile.login) || (data && data.id) || 'API token';
            return {
                name: login + ' (' + String(context.domain).toLowerCase() + ')',
                id: data && data.id
            };
        },

        validate: async (context) => {

            await getCurrentUser(context);
            return true;
        }
    }
};
