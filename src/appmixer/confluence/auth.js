'use strict';

const lib = require('./lib');

// OAuth 2.0 (3LO): https://developer.atlassian.com/cloud/confluence/oauth-2-3lo-apps/
// Calls go to https://api.atlassian.com/ex/confluence/{cloudId}/..., so the cloud id
// of the chosen site is stored in the profile info.

async function requestToken(context, body) {

    const { data } = await context.httpRequest({
        method: 'POST',
        url: 'https://auth.atlassian.com/oauth/token',
        data: {
            client_id: context.clientId,
            client_secret: context.clientSecret,
            ...body
        }
    });

    const accessTokenExpDate = new Date();
    accessTokenExpDate.setSeconds(accessTokenExpDate.getSeconds() + data.expires_in);
    return {
        accessToken: data.access_token,
        accessTokenExpDate,
        // Atlassian rotates refresh tokens: keep the new one when it comes back.
        refreshToken: data.refresh_token || context.refreshToken
    };
}

module.exports = {

    type: 'oauth2',


    definition: initData => {

        return {
            clientId: initData.clientId,
            clientSecret: initData.clientSecret,

            accountNameFromProfileInfo: 'url',

            scope: [
                'offline_access',
                'read:page:confluence',
                'write:page:confluence',
                'delete:page:confluence',
                'read:space:confluence',
                'write:comment:confluence',
                'read:label:confluence',
                'write:label:confluence',
                'read:content-details:confluence',
                'write:attachment:confluence',
                'search:confluence'
            ],

            pre: function() {
                return {
                    confluenceSite: {
                        type: 'text',
                        name: 'Confluence Site',
                        tooltip: 'Optional. When your Atlassian account can reach more than one site, enter the one to connect, e.g. <code>acme.atlassian.net</code>. Leave empty to connect the first Confluence site.'
                    }
                };
            },

            authUrl(context) {

                const params = new URLSearchParams({
                    audience: 'api.atlassian.com',
                    client_id: context.clientId,
                    scope: context.scope.join(' '),
                    redirect_uri: context.callbackUrl,
                    state: context.ticket,
                    response_type: 'code',
                    prompt: 'consent'
                });
                return `https://auth.atlassian.com/authorize?${params.toString()}`;
            },

            async requestAccessToken(context) {

                return requestToken(context, {
                    grant_type: 'authorization_code',
                    code: context.authorizationCode,
                    redirect_uri: context.callbackUrl
                });
            },

            async refreshAccessToken(context) {

                return requestToken(context, {
                    grant_type: 'refresh_token',
                    refresh_token: context.refreshToken
                });
            },

            async requestProfileInfo(context) {

                const { data } = await context.httpRequest({
                    method: 'GET',
                    url: 'https://api.atlassian.com/oauth/token/accessible-resources',
                    headers: {
                        'Authorization': `Bearer ${context.accessToken}`,
                        'Accept': 'application/json'
                    }
                });

                const site = lib.pickSite(data, context.confluenceSite);
                return {
                    cloudId: site.id,
                    name: site.name,
                    url: site.url
                };
            },

            async validateAccessToken(context) {

                return context.accessTokenExpDate > new Date();
            }
        };
    }
};
