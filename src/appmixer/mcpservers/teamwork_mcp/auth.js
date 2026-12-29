'use strict';

const AUTH_URL = 'https://www.teamwork.com/launchpad/login';
const TOKEN_URL = 'https://www.teamwork.com/launchpad/v1/token.json';

/**
 * Teamwork.com OAuth for the MCP server, so the module works without the Teamwork connector installed.
 * Same Teamwork launchpad flow as appmixer.teamwork, but its own service (appmixer:mcpservers:teamwork_mcp)
 * with its own service configuration and accounts.
 */

/**
 * Teamwork's own reason from an error response: the launchpad answers
 * `{ error_description, message }`, a site `{ content: { errors: [...] } }` or `{ MESSAGE }`.
 * @param {*} data The response body.
 * @returns {string}
 */
const reasonOf = data => {

    if (typeof data === 'string') {
        // An HTML error page (a proxy's 502) is no reason worth showing.
        return data.trim().startsWith('<') ? '' : data.trim().slice(0, 500);
    }
    const errors = data?.content?.errors;
    const reason = data?.error_description || data?.message || data?.MESSAGE
        || (Array.isArray(errors) ? errors.join(', ') : '');
    return typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
};

/**
 * Send a request to Teamwork. The HTTP client's error never leaves this function: its config
 * holds the request, with the client secret or the Authorization header. The error thrown
 * instead says what was asked, the HTTP status (also as `statusCode`) and Teamwork's own reason,
 * or the network cause.
 * @param {object} context
 * @param {object} options Options of context.httpRequest.
 * @param {string} what What the request does, for the error message.
 * @returns {Promise<object>} The response.
 */
const request = async (context, options, what) => {

    try {
        return await context.httpRequest(options);
    } catch (err) {
        const status = err.response?.status;
        if (status) {
            const reason = reasonOf(err.response.data);
            const error = new Error(`Teamwork answered HTTP ${status} to ${what}${reason ? `: ${reason}` : '.'}`);
            // The engine reads the status to tell a rejected token (400, 401, 403: refresh it, then
            // mark the account invalid) from a failure that passes (429, 5xx: try again).
            error.statusCode = status;
            throw error;
        }
        throw new Error(`Cannot reach Teamwork to ${what}: ${err.code || err.message}`);
    }
};

module.exports = {

    type: 'oauth2',

    definition: () => {

        // The site API endpoint comes with the token response and is needed for the profile request.
        // Kept per definition() call, not per module, so concurrent connects do not see each other's site.
        let accountURL = null;

        return {

            authUrl: AUTH_URL,

            accountNameFromProfileInfo: 'emailAddress',

            requestAccessToken: async context => {

                const response = await request(context, {
                    method: 'POST',
                    url: TOKEN_URL,
                    headers: { 'Content-Type': 'application/json' },
                    data: {
                        code: context.authorizationCode,
                        redirect_uri: context.callbackUrl,
                        client_id: context.clientId,
                        client_secret: context.clientSecret
                    }
                }, 'exchange the authorization code for an access token');

                accountURL = response.data?.installation?.apiEndPoint;
                if (!accountURL) {
                    throw new Error('Teamwork did not return the site API endpoint.');
                }

                return {
                    accessToken: response.data['access_token']
                };
            },

            requestProfileInfo: async context => {

                const response = await request(context, {
                    method: 'GET',
                    url: new URL('/me.json', accountURL).toString(),
                    headers: { 'Authorization': `Bearer ${context.accessToken}` }
                }, 'read the user profile');

                return {
                    emailAddress: response.data.person['email-address'],
                    accountURL
                };
            },

            validateAccessToken: async context => {

                await request(context, {
                    method: 'GET',
                    url: new URL('/me.json', context.profileInfo.accountURL).toString(),
                    headers: { 'Authorization': `Bearer ${context.accessToken}` }
                }, 'validate the access token');
            }
        };
    }
};
