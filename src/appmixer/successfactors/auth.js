'use strict';

const lib = require('./lib');

// SAP SuccessFactors: OAuth 2.0 with a SAML bearer assertion.
// https://help.sap.com/docs/SAP_SUCCESSFACTORS_PLATFORM/d599f15995d348a1b45ba5603e2aba9b/d9a9545305004187986c866de2b66987.html
//
// There is no multitenant OAuth app and no consent screen: the customer's admin registers an OAuth
// client in their own tenant (Admin Center > API Center > OAuth Configuration for OData) with an
// X.509 certificate and gets an API key. The connector signs a SAML assertion with the matching
// private key and exchanges it for a 24-hour bearer token (no refresh token). The `pwd` auth type
// keeps that token on the account and calls validate() again shortly before it expires.
// Neither /oauth/idp (it needs the private key sent to SAP, deprecated) nor HTTP Basic
// (deprecated, removed in 2027) is used.

module.exports = {

    type: 'pwd',

    definition: {

        auth: {
            apiServer: {
                type: 'text',
                name: 'API Server URL',
                required: true,
                tooltip: 'The API server of your data center, for example <code>https://api17.sapsf.com</code> or ' +
                    '<code>https://api-eu10.hr.cloud.sap</code>. See "List of SAP SuccessFactors API Servers" in the ' +
                    'SAP Help Portal. It is not the URL you log in to.'
            },
            companyId: {
                type: 'text',
                name: 'Company ID',
                required: true,
                tooltip: 'Your SuccessFactors company ID (user menu > Show version information).'
            },
            apiKey: {
                type: 'text',
                name: 'API Key',
                required: true,
                tooltip: 'The API key of the OAuth client application. In SuccessFactors open Admin Center > ' +
                    '<b>Manage OAuth2 Client Applications</b> > Register Client Application, paste the X.509 certificate ' +
                    '(Base64 body only, without the BEGIN/END lines) and copy the generated API key.'
            },
            userId: {
                type: 'text',
                name: 'User ID',
                required: true,
                tooltip: 'The SuccessFactors user ID the connector acts as (not the username). Its role-based ' +
                    'permissions decide what the API returns; a user without permissions gets empty results, not ' +
                    'an error. If the client application is bound to users, this user must be on the list.'
            },
            privateKey: {
                type: 'password',
                name: 'Private Key',
                required: true,
                tooltip: 'The RSA private key (PEM, PKCS#1 or PKCS#8, unencrypted) that belongs to the certificate ' +
                    'registered for the API key. Generate a key pair for this connection only, e.g. ' +
                    '<code>openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 730 -keyout key.pem -out cert.pem ' +
                    '-subj "/CN=Appmixer"</code>. The key never leaves this server; only signed assertions are sent.'
            }
        },

        accountNameFromProfileInfo: context => {

            return `${String(context.userId || '').trim()}@${String(context.companyId || '').trim()}`;
        },

        validate: async context => {

            const credentials = {
                apiServer: context.apiServer,
                companyId: context.companyId,
                apiKey: context.apiKey,
                userId: context.userId,
                privateKey: context.privateKey
            };
            // Throws on an invalid API server before any request is made.
            const origin = lib.apiOrigin(credentials.apiServer);
            const { token, expires } = await lib.mintToken(context, credentials);

            const userId = String(credentials.userId).trim();
            try {
                await context.httpRequest({
                    method: 'GET',
                    // A user ID is a string key, also when it is all digits.
                    url: `${origin}/odata/v2/User(${encodeURIComponent(lib.quote(userId))})?` +
                        lib.queryString({ $select: 'userId,username' }),
                    headers: {
                        'Accept': 'application/json',
                        ...lib.USAGE_HEADERS,
                        'Authorization': `Bearer ${token}`
                    }
                });
            } catch (err) {
                const status = err && err.response && err.response.status;
                const detail = lib.errorDetail(err && err.response && err.response.data);
                throw new Error(
                    `The access token was issued, but reading the user "${userId}" failed` +
                    `${status ? ` (HTTP ${status})` : ''}${detail ? `: ${detail}` : ''}. ` +
                    'Check the User ID and that its role allows reading users through the OData API.'
                );
            }

            return { token, expires };
        }
    }
};
