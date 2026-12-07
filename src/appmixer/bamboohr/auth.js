'use strict';

const lib = require('./lib');

// BambooHR OAuth 2.0: https://documentation.bamboohr.com/docs/getting-started (section "OAuth flow").
// The app (client ID/secret, redirect URI, scopes) is registered in the BambooHR Developer Portal,
// https://developers.bamboohr.com. Every company has its own authorize and token endpoints on
// https://<companyDomain>.bamboohr.com, so the user enters the company domain before the redirect.
// Access tokens live 3600 s; a refresh token is returned only when offline_access is requested.

// Refresh this long before BambooHR's own expiry, so a call that starts just before the deadline
// does not go out with a token that expires in flight.
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;

// The scopes of every endpoint the components call (OAuth Scopes in https://documentation.bamboohr.com/reference).
// The app registered in the Developer Portal must have all of them, or BambooHR answers invalid_scope.
const SCOPES = [
    'openid',
    'offline_access',
    // Act as the user who connects the account, with their access level, as an API key did.
    'public.user',
    'company:info',
    'employee',
    'employee.write',
    'employee:file',
    'employee:file.write',
    'employee:photo',
    'field',
    'report',
    'time_off',
    'time_off.write',
    'time_off:requests',
    'time_off:requests.write',
    'webhooks',
    'webhooks.write'
];

const toTokens = (data, context) => {

    if (!data || !data.access_token) {
        throw new Error('BambooHR did not return an access token.');
    }
    const tokens = {
        accessToken: data.access_token,
        // Keep the current refresh token when a refresh answer does not carry a new one.
        refreshToken: data.refresh_token || context.refreshToken || null
    };
    const expiresIn = Number(data.expires_in) || 3600;
    tokens.accessTokenExpDate = new Date(Date.now() + expiresIn * 1000 - EXPIRY_MARGIN_MS);
    return tokens;
};

// The token endpoint takes the client credentials in a JSON body, as the docs show it.
// lib.serviceOrigin() allowlists the domain first: the client secret goes to *.bamboohr.com only.
const requestTokens = async (context, params) => {

    const { data } = await context.httpRequest({
        method: 'POST',
        url: `${lib.serviceOrigin(context.companyDomain)}/token.php?request=token`,
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        data: {
            client_id: context.clientId,
            client_secret: context.clientSecret,
            redirect_uri: context.callbackUrl,
            ...params
        }
    });
    return toTokens(data, context);
};

const bearer = (context) => ({ 'Accept': 'application/json', 'Authorization': `Bearer ${context.accessToken}` });

module.exports = {

    type: 'oauth2',

    definition: {

        scope: SCOPES,

        pre: {
            companyDomain: {
                type: 'text',
                name: 'Company Domain',
                tooltip: 'The subdomain of your BambooHR URL: for <i>https://acme.bamboohr.com</i> enter <b>acme</b>.',
                required: true
            }
        },

        // BambooHR separates scopes with "+". {{companyDomain}} is filled in from the pre form.
        authUrl: (context) => {

            return 'https://{{companyDomain}}.bamboohr.com/authorize.php?request=authorize'
                + '&response_type=code'
                + `&client_id=${encodeURIComponent(context.clientId)}`
                + `&redirect_uri=${encodeURIComponent(context.callbackUrl)}`
                + `&state=${encodeURIComponent(context.ticket)}`
                + `&scope=${context.scope.map(encodeURIComponent).join('+')}`;
        },

        requestAccessToken: async (context) => {

            return requestTokens(context, {
                grant_type: 'authorization_code',
                code: context.authorizationCode
            });
        },

        refreshAccessToken: async (context) => {

            if (!context.refreshToken) {
                throw new context.InvalidTokenError('The BambooHR access token has expired. Reconnect the account.');
            }
            try {
                return await requestTokens(context, {
                    grant_type: 'refresh_token',
                    refresh_token: context.refreshToken
                });
            } catch (err) {
                const status = err.response && err.response.status;
                // A revoked or expired refresh token: only a new authorization helps.
                if (status === 400 || status === 401) {
                    throw new context.InvalidTokenError('The BambooHR refresh token is no longer valid. Reconnect the account.');
                }
                throw err;
            }
        },

        accountNameFromProfileInfo: 'name',

        // The caller's own employee record (ID 0) names the account; a user without an employee
        // record gets {"id": "0"} only and falls back to the company name and host.
        requestProfileInfo: async (context) => {

            const origin = lib.serviceOrigin(context.companyDomain);
            const host = origin.replace('https://', '');
            let company = host;
            try {
                const { data } = await context.httpRequest({
                    method: 'GET',
                    url: `${origin}/api/v1/meta/company`,
                    headers: bearer(context)
                });
                company = (data && data.name) || host;
            } catch (err) {
                // company:info missing on the app: name the account by host.
            }
            try {
                const { data } = await context.httpRequest({
                    method: 'GET',
                    url: `${origin}/api/v1/employees/0`,
                    params: { fields: 'firstName,lastName,workEmail' },
                    headers: bearer(context)
                });
                const name = [data && data.firstName, data && data.lastName].filter(Boolean).join(' ');
                if (name) {
                    return { name: `${name} (${company})`, email: data.workEmail, companyDomain: host };
                }
            } catch (err) {
                // No employee record for the user.
            }
            return { name: company === host ? host : `${company} (${host})`, companyDomain: host };
        },

        // One cheap read every user may do: the first employee of the list.
        validateAccessToken: async (context) => {

            try {
                await context.httpRequest({
                    method: 'GET',
                    url: `${lib.serviceOrigin(context.companyDomain)}/api/v1/employees`,
                    params: { 'page[limit]': 1 },
                    headers: bearer(context)
                });
            } catch (err) {
                const status = err.response && err.response.status;
                if (status === 401) {
                    throw new context.InvalidTokenError('BambooHR rejected the access token (401). Reconnect the account.');
                }
                throw err;
            }
        }
    }
};
