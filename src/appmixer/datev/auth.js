'use strict';

const crypto = require('crypto');
const lib = require('./lib');

// DATEV Online APIs: OpenID Connect authorization code flow with PKCE (S256) for a confidential
// client, https://developer.datev.de/en/guides/authentication
// - state and nonce are required, at least 20 characters each
// - the token endpoint takes the client credentials as HTTP Basic authorization, for refresh too
// - access tokens live 15 minutes. Only "offline_access" together with the client-dataset scope
//   datev:iam:client:<consultant>-<client> gives a refresh token for unattended flows (2 years,
//   renewed by every refresh). That token works only with APIs that carry the client ID in the
//   path, so one Appmixer account is one client dataset (Mandant) and the consultant and client
//   numbers are asked for before the login.
// - refresh tokens are single-use: every refresh returns a new one, which has to be stored.

// Scopes every account gets. datev:accounting:clients is needed for the permission check after the
// login (GET /clients/{client-id}), which DATEV makes mandatory. The scopes of the data services
// (documents, EXTF files, data exchange) come from the components a flow uses.
const BASE_SCOPE = ['openid', 'profile', 'email', 'offline_access', 'datev:accounting:clients'];

// Refresh this long before DATEV's own expiry so a call that starts just before the deadline does
// not go out with a token that expires in flight.
const EXPIRY_MARGIN_MS = 60 * 1000;

const base64url = (buffer) => buffer.toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

// The PKCE verifier has to be the same in authUrl and requestAccessToken, and the auth module
// keeps no state between them, so it is derived from the ticket. Hashing ticket and client secret
// gives 43 characters (the minimum RFC 7636 allows) that nobody can derive from the ticket alone.
const codeVerifier = (context) => base64url(crypto.createHash('sha256')
    .update('datev-pkce:' + context.ticket + ':' + (context.clientSecret || ''))
    .digest());

// DATEV requires a nonce of at least 20 characters; it comes back in the ID token.
const nonce = (context) => crypto.createHash('sha256').update('datev-nonce:' + context.ticket).digest('hex');

const basicAuthorization = (context) => 'Basic ' + Buffer.from(context.clientId + ':' + context.clientSecret).toString('base64');

/**
 * The claims of an ID token. Only read to compare the nonce: the token comes straight from DATEV's
 * token endpoint over TLS (OpenID Connect Core 3.1.3.7).
 * @param {string} idToken
 * @returns {object|null}
 */
const idTokenClaims = (idToken) => {

    const payload = typeof idToken === 'string' ? idToken.split('.')[1] : null;
    if (!payload) {
        return null;
    }
    try {
        return JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    } catch (e) {
        return null;
    }
};

const tokenRequest = async (context, params) => {

    const { data } = await context.httpRequest({
        method: 'POST',
        url: lib.environment(context).tokenUrl,
        headers: {
            'Authorization': basicAuthorization(context),
            'Content-Type': 'application/x-www-form-urlencoded',
            'Accept': 'application/json'
        },
        data: new URLSearchParams(params).toString()
    });
    return data;
};

const toTokens = (data, context) => {

    const tokens = {
        accessToken: data.access_token,
        // Single-use: always store the refresh token of this answer.
        refreshToken: data.refresh_token || context.refreshToken || null
    };
    if (data.expires_in) {
        tokens.accessTokenExpDate = new Date(Date.now() + data.expires_in * 1000 - EXPIRY_MARGIN_MS);
    }
    return tokens;
};

const userinfo = async (context) => {

    const { data } = await context.httpRequest({
        method: 'GET',
        url: lib.environment(context).userinfoUrl,
        headers: { 'Authorization': 'Bearer ' + context.accessToken, 'Accept': 'application/json' }
    });
    return data || {};
};

module.exports = {

    type: 'oauth2',

    definition: {

        scope: BASE_SCOPE,

        scopeDelimiter: ' ',

        pre: {
            consultantNumber: {
                type: 'text',
                name: 'Consultant Number (Beraternummer)',
                tooltip: 'The consultant number of the tax advisor that keeps the client dataset, 4 to 7 digits (for example <b>455148</b> in the DATEV sandbox).',
                required: true
            },
            clientNumber: {
                type: 'text',
                name: 'Client Number (Mandantennummer)',
                tooltip: 'The number of the client dataset (Mandant), 1 to 5 digits (for example <b>1</b> in the DATEV sandbox). One account connects one client dataset; connect another account for another client.',
                required: true
            }
        },

        authUrl: (context) => {

            const env = lib.environment(context);
            const verifier = codeVerifier(context);
            const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
            const scopes = [...new Set([...BASE_SCOPE, ...(context.scope || [])])];

            // The client-dataset scope carries the "pre" fields, which the engine fills into the
            // {{consultantNumber}} / {{clientNumber}} placeholders. They are checked in
            // requestAccessToken, before the code is exchanged.
            const scope = scopes.map(encodeURIComponent).join('%20')
                + '%20' + encodeURIComponent('datev:iam:client:') + '{{consultantNumber}}-{{clientNumber}}';

            return env.authorizeUrl
                + '?response_type=code'
                + '&client_id=' + encodeURIComponent(context.clientId)
                + '&redirect_uri=' + encodeURIComponent(context.callbackUrl)
                + '&scope=' + scope
                + '&state=' + encodeURIComponent(context.ticket)
                + '&nonce=' + nonce(context)
                + '&code_challenge=' + challenge
                + '&code_challenge_method=S256';
        },

        requestAccessToken: async (context) => {

            // Refuse invalid consultant or client numbers before anything is sent.
            lib.clientIdentity(context);

            const data = await tokenRequest(context, {
                'grant_type': 'authorization_code',
                'code': context.authorizationCode,
                'redirect_uri': context.callbackUrl,
                'code_verifier': codeVerifier(context)
            });

            const claims = idTokenClaims(data.id_token);
            if (claims && claims.nonce && claims.nonce !== nonce(context)) {
                throw new Error('DATEV returned an ID token for another login (nonce mismatch). Connect the account again.');
            }
            return toTokens(data, context);
        },

        refreshAccessToken: async (context) => {

            const InvalidTokenError = context.InvalidTokenError || Error;
            if (!context.refreshToken) {
                throw new InvalidTokenError('The DATEV login has no refresh token. Reconnect the account.');
            }
            try {
                const data = await tokenRequest(context, {
                    'grant_type': 'refresh_token',
                    'refresh_token': context.refreshToken
                });
                return toTokens(data, context);
            } catch (err) {
                // invalid_grant: the refresh token expired, was revoked or was used twice (which
                // makes DATEV invalidate the whole session). Only a new login helps.
                const status = err && err.response && err.response.status;
                const body = (err && err.response && err.response.data) || {};
                if (status === 400 || status === 401 || body.error === 'invalid_grant') {
                    throw new InvalidTokenError('The DATEV login is no longer valid'
                        + (body.error_description ? ' (' + body.error_description + ')' : '')
                        + '. Reconnect the account.');
                }
                throw err;
            }
        },

        // DATEV: a long-lived token for a client ID does not prove the user may use the client.
        // "The connection must only be shown to the customer as successful once GET Clients has
        // confirmed the correct permissions."
        // https://developer.datev.de/en/product-detail/accounting-extf-files/2.0/documentation/interface-requirements
        requestProfileInfo: async (context) => {

            const { clientId, consultantNumber, clientNumber } = lib.clientIdentity(context);

            let user = {};
            try {
                user = await userinfo(context);
            } catch (err) {
                // The name of the user is shown next to the account; the connection does not depend on it.
                user = {};
            }

            let client;
            try {
                ({ data: client } = await lib.apiRequest(context, { api: 'clients', path: '/clients/' + clientId }));
            } catch (err) {
                throw new Error('DATEV did not confirm access to the client dataset ' + clientId + ': ' + err.message
                    + ' Check the consultant and client number and that the DATEV user has the permission for the client.');
            }
            const services = Array.isArray(client && client.services) ? client.services : [];
            if (!services.length) {
                throw new Error('No DATEV data service is activated for the client dataset ' + clientId
                    + ', or the DATEV user lacks the permission for it. Order and activate the data service at DATEV '
                    + '(http://go.datev.de/datenservices-einrichten) and connect again.');
            }

            return {
                clientId: client.id || clientId,
                clientName: client.name,
                consultantNumber,
                clientNumber,
                services: services.map(service => service.name),
                name: user.name,
                email: user.email,
                sub: user.sub
            };
        },

        accountNameFromProfileInfo: (context) => {

            const profile = context.profileInfo || {};
            return (profile.clientName ? profile.clientName + ' ' : '') + '(' + profile.clientId + ')';
        },

        validateAccessToken: async (context) => {

            await userinfo(context);
            return true;
        }
    }
};
