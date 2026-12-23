'use strict';

const { URL } = require('url');
const { URLSearchParams } = require('url');
const FormData = require('form-data');

// Scopes that make authUrl() request a bot token as well (see needsBot there).
const BOT_SCOPES = ['chat:write', 'app_mentions:read'];

// auth.test errors that mean the token no longer works.
const USER_TOKEN_INVALID_ERRORS = ['invalid_auth', 'account_inactive', 'token_revoked', 'no_permission'];
const BOT_TOKEN_INVALID_ERRORS = ['invalid_auth', 'account_inactive', 'token_revoked'];

const hasBotScope = scope => {

    const scopes = Array.isArray(scope) ? scope : String(scope || '').split(/[\s,]+/);
    return scopes.some(item => BOT_SCOPES.includes(item));
};

const authTest = (context, token) => {

    return context.httpRequest({
        method: 'POST',
        url: 'https://slack.com/api/auth.test',
        headers: {
            'Authorization': `Bearer ${token}`
        },
        json: true
    });
};

const checkToken = async (context, token, invalidTokenErrors) => {

    const response = await authTest(context, token);
    if (!response.data) {
        throw new Error(response.status);
    }
    if (response.data.ok) {
        return;
    }
    if (invalidTokenErrors.includes(response.data.error)) {
        throw new context.InvalidTokenError(response.data.error);
    }
    throw new Error(response.data.error);
};

module.exports = {

    type: 'oauth2',

    definition: () => {

        // The bot token is only in the oauth.v2.access response, so it has to survive until requestProfileInfo.
        // It moves to the token storage once core can store it there (Appmixer-ai/appmixer-core#5494).
        let botToken = null;

        return {

            accountNameFromProfileInfo: 'id',

            authUrl: context => {

                // Some user-token scopes have a differently named bot-token counterpart; requesting the
                // user name in the bot `scope` makes Slack reject the whole consent with
                // "Invalid permissions requested" (seen with CreateChannel's channels:write).
                const BOT_SCOPE_FOR_USER_SCOPE = {
                    'channels:write': 'channels:manage'
                };
                // Scopes Slack grants to the bot only (no user-token counterpart). In `user_scope` they make
                // Slack reject the consent, so they are requested in the bot `scope` only (NewMention).
                const BOT_ONLY_SCOPES = ['app_mentions:read'];
                const requestedScopes = Array.isArray(context.scope) ? context.scope : [];
                const userScopes = requestedScopes.filter(scope => !BOT_ONLY_SCOPES.includes(scope));
                const needsBot = requestedScopes.some(scope => scope === 'chat:write' || BOT_ONLY_SCOPES.includes(scope));
                const botScopes = [...new Set([
                    // Join public channels in a workspace
                    'channels:join',
                    // New Slack apps do not begin life with the ability to post in all public channels.
                    // For your new Slack app to gain the ability to post in all public channels, request the chat:write.public scope.
                    'chat:write.public',
                    'chat:write.customize',
                    // Include any additional scopes requested by the component
                    ...requestedScopes.map(scope => BOT_SCOPE_FOR_USER_SCOPE[scope] || scope)
                ])];

                let urlObject = new URL('https://slack.com/oauth/v2/authorize');
                let params = new URLSearchParams([
                    ['client_id', context.clientId],
                    ['redirect_uri', context.callbackUrl],
                    ['state', context.ticket]
                ]);
                if (requestedScopes.length > 0) {
                    // this is the reason, why 'authUrl' is implemented in this auth.js module, in order to
                    // get user token and not a bot token, the scope has to be in the 'user_scope' param and
                    // not in the default Oauth2 'scope' param.
                    userScopes.push('groups:history');
                    params.append('user_scope', userScopes.join(','));

                    if (needsBot) {
                        // When sending messages (or receiving app mentions), we need to add the bot scopes as well.
                        params.append('scope', botScopes.join(','));
                    }
                }
                urlObject.search = params;
                return urlObject.toString();
            },

            requestAccessToken: context => {

                const form = new FormData();
                form.append('code', context.authorizationCode);
                form.append('grant_type', 'authorization_code');
                form.append('redirect_uri', context.callbackUrl);
                form.append('client_id', context.clientId);
                form.append('client_secret', context.clientSecret);

                return context.httpRequest({
                    method: 'POST',
                    url: 'https://slack.com/api/oauth.v2.access',
                    headers: form.getHeaders(),
                    data: form.getBuffer()
                }).then(response => {
                    if (!response.data) {
                        throw new Error(response.status);
                    }
                    if (!response.data.ok) {
                        throw new Error(response.data.error);
                    }
                    // If doing OAuth2 for a bot, store the bot token.
                    botToken = response.data['token_type'] === 'bot' ? response.data['access_token'] : null;

                    return {
                        accessToken: response.data['authed_user']['access_token'],
                        refreshToken: null
                    };
                });
            },

            requestProfileInfo: async context => {

                // The account name comes from the token itself (auth.test), not from state kept between calls.
                const { data } = await authTest(context, context.accessToken);
                if (!data?.ok) {
                    throw new Error(data?.error || 'auth.test failed');
                }
                return {
                    // Same format as before ("<user id> - <team name>") so existing accounts keep their name.
                    'id': data['user_id'] + (data['team'] ? ' - ' + data['team'] : ''),
                    // botToken coming from the requestAccessToken method, received from Slack API when exchanging the authorization code.
                    botToken
                };
            },

            validateAccessToken: async context => {

                await checkToken(context, context.accessToken, USER_TOKEN_INVALID_ERRORS);

                if (!hasBotScope(context.scope)) {
                    // A token without bot scopes is tested as before.
                    return;
                }

                const accountBotToken = context.profileInfo?.botToken;
                if (!accountBotToken) {
                    if (context.config?.usesAuthHub) {
                        // The Authentication Hub sends bot messages on its side; nothing to test here.
                        return;
                    }
                    throw new context.InvalidTokenError(
                        'The Slack bot token is missing for this account. Reconnect the account ' +
                        'so that components sending messages as the bot can use it.'
                    );
                }
                await checkToken(context, accountBotToken, BOT_TOKEN_INVALID_ERRORS);
            }
        };
    }
};
