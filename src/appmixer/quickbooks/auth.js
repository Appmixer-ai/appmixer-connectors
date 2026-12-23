'use strict';
const { requestAccessToken, getBaseUrl } = require('./commons');

/**
 * Intuit's own reason from an error response: the OpenID userinfo endpoint answers
 * `{ error, error_description }`, the accounting API `{ Fault: { Error: [{ Message, Detail }] } }`.
 * @param {*} data The response body.
 * @returns {string}
 */
const reasonOf = data => {

    if (typeof data === 'string') {
        // An HTML error page (a proxy's 502) is no reason worth showing.
        return data.trim().startsWith('<') ? '' : data.trim().slice(0, 500);
    }
    const fault = Array.isArray(data?.Fault?.Error) ? data.Fault.Error[0] : null;
    const reason = data?.error_description || data?.error || fault?.Detail || fault?.Message || data?.message;
    return typeof reason === 'string' ? reason.trim().slice(0, 500) : '';
};

/**
 * Read the OpenID Connect userinfo of the connected account. The HTTP client's error never leaves
 * this function (its config holds the Authorization header). The error thrown instead keeps the
 * HTTP status as `statusCode`: the engine reads it to tell a rejected token (400, 401, 403: refresh
 * it, then mark the account invalid) from a failure that passes (429, 5xx, network: try again).
 * @param {object} context
 * @param {string} what What the request does, for the error message.
 * @returns {Promise<object>} The userinfo.
 */
const requestUserInfo = async (context, what) => {

    let response;
    try {
        response = await context.httpRequest({
            url: `${getBaseUrl(context, true)}/v1/openid_connect/userinfo`,
            method: 'GET',
            headers: {
                Authorization: `Bearer ${context.auth?.accessToken || context.accessToken}`,
                accept: 'application/json'
            }
        });
    } catch (err) {
        const status = err.response?.status;
        if (status) {
            const reason = reasonOf(err.response.data);
            const error = new Error(`QuickBooks answered HTTP ${status} to ${what}${reason ? `: ${reason}` : '.'}`);
            error.statusCode = status;
            throw error;
        }
        throw new Error(`QuickBooks could not be reached to ${what}: ${err.code || err.message}`);
    }
    return response.data;
};

module.exports = {

    type: 'oauth2',

    definition: () => {

        let companyId;

        return {

            scope: [
                'com.intuit.quickbooks.accounting',
                'openid',
                'profile',
                'email',
                'phone',
                'address'
            ],

            scopeDelimiter: ' ',

            authUrl: 'https://appcenter.intuit.com/connect/oauth2',

            requestAccessToken,

            refreshAccessToken: 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',

            accountNameFromProfileInfo: context => {

                const { companyId, email } = context.profileInfo;
                const obfuscatedCompanyId = companyId.replace(/^(.{4}).*(.{4})$/, '$1...$2');

                // Format: info@acme.com (1284...1416)
                return `${email} (${obfuscatedCompanyId})`;
            },

            processRedirectionCallback: async params => {

                companyId = params.realmId || null;
            },

            requestProfileInfo: async context => {

                const data = await requestUserInfo(context, 'read the profile of the account');
                data.companyId = companyId;
                return data;
            },

            validateAccessToken: async context => {

                // The engine ignores what this returns; only a thrown error with statusCode
                // 400/401/403 makes it refresh the token (and mark the account invalid if that fails).
                const data = await requestUserInfo(context, 'validate the access token');
                data.companyId = companyId;
                return data;
            }
        };
    }
};
