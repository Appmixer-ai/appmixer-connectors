'use strict';

// Graph API error code for an invalid or expired access token.
const INVALID_TOKEN_CODE = 190;

module.exports = {

    type: 'oauth2',

    definition: {

        scope: ['public_profile', 'email'],

        authUrl: context => {

            const params = {
                'client_id': context.clientId,
                'redirect_uri': context.callbackUrl,
                'scope': context.scope.join(', '),
                'state': context.ticket
            };
            return 'https://www.facebook.com/v25.0/dialog/oauth?' + new URLSearchParams(params).toString();
        },

        requestAccessToken: async context => {

            const params = {
                'client_id': context.clientId,
                'redirect_uri': context.callbackUrl,
                'client_secret': context.clientSecret,
                'code': context.authorizationCode
            };

            const url = 'https://graph.facebook.com/v25.0/oauth/access_token';

            const response = await context.httpRequest.get(url + '?' + new URLSearchParams(params).toString());
            let newDate = new Date();
            newDate.setTime(newDate.getTime() + (response.data['expires_in'] * 1000));
            return {
                accessToken: response.data['access_token'],
                accessTokenExpDate: newDate
            };
        },

        accountNameFromProfileInfo: context => {

            return context.profileInfo['name'] || context.profileInfo['id'].toString();
        },

        requestProfileInfo: async context => {

            const url = `https://graph.facebook.com/v25.0/me?access_token=${context.accessToken}`;
            const response = await context.httpRequest.get(url);
            return response.data;
        },

        refreshAccessToken: async context => {

            const params = {
                'access_token': context.accessToken,
                'client_id': context.clientId,
                'client_secret': context.clientSecret,
                'fb_exchange_token': context.accessToken,
                'grant_type': 'fb_exchange_token'
            };

            const url = 'https://graph.facebook.com/v25.0/oauth/access_token';

            const response = await context.httpRequest.get(url + '?' + new URLSearchParams(params).toString());
            let newDate = new Date();
            newDate.setTime(newDate.getTime() + (response.data['expires_in'] * 1000));
            return {
                accessToken: response.data['access_token'],
                accessTokenExpDate: newDate
            };
        },

        validateAccessToken: async context => {

            const url = `https://graph.facebook.com/v25.0/me?access_token=${context.accessToken}`;
            try {
                await context.httpRequest.get(url);
            } catch (err) {
                const status = err.response?.status ?? err.statusCode;
                const fbError = err.response?.data?.error;
                // Meta answers a rejected (expired, revoked, malformed) token with HTTP 400 and error code 190.
                // https://developers.facebook.com/docs/graph-api/guides/error-handling
                if (fbError?.code === INVALID_TOKEN_CODE || status === 401) {
                    throw new context.InvalidTokenError(fbError?.message || err.message);
                }
                // Meta uses 4xx for rate limits and permission errors too (codes 4, 17, 32, 613, ...).
                // Throw without the HTTP status so the engine does not take them for a rejected token.
                const message = fbError?.message || err.message;
                const error = new Error(`Facebook token validation failed${status ? ` (HTTP ${status})` : ''}: ${message}`);
                if (fbError?.code !== undefined) {
                    error.code = fbError.code;
                }
                throw error;
            }
        }
    }
};
