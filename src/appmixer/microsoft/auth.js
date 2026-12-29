'use strict';

const hasTenant = function(context) {
    const microsoftTenant = context.config?.microsoftTenant;
    if (microsoftTenant === undefined) {
        return false;
    }
    return microsoftTenant === true || typeof microsoftTenant === 'string' && microsoftTenant.toLowerCase() === 'true' || false;
};

const nonEmptyString = function(value) {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
};

// Tenant preset by the admin in the connector configuration ('appmixer:microsoft' -> 'tenantId').
const configTenant = function(context) {
    return nonEmptyString(context.config?.tenantId);
};

// Tenant for the token and refresh endpoints. An account created with the user-facing 'Tenant' field keeps
// using the tenant stored on it, so changing the configuration later does not break its tokens. Otherwise the
// tenant preset in the configuration, otherwise 'common'.
const resolveTenant = function(context) {
    return nonEmptyString(context.microsoftTenant) || configTenant(context) || 'common';
};

module.exports = {

    type: 'oauth2',

    definition: {

        scope: ['offline_access', 'user.read'],

        scopeDelimiter: ' ',

        pre: function(context) {
            if (configTenant(context)) {
                // The tenant is preset by the admin, the user only clicks Connect.
                return;
            }

            if (hasTenant(context)) {
                return {
                    microsoftTenant: {
                        type: 'text',
                        name: 'Tenant',
                        tooltip: 'Specify the Tenant. Valid values are common, organizations, consumers, and tenant identifiers.'
                    }
                };
            }

            return;
        },

        authUrl: context => {
            const presetTenant = configTenant(context);
            let microsoftTenantId = 'common';
            if (presetTenant) {
                microsoftTenantId = encodeURIComponent(presetTenant);
            } else if (hasTenant(context)) {
                microsoftTenantId = '{{microsoftTenant}}';
            }

            return `https://login.microsoftonline.com/${microsoftTenantId}/oauth2/v2.0/authorize`
                + `?client_id=${encodeURIComponent(context.clientId)}`
                + '&response_type=code'
                + '&prompt=select_account'
                + `&redirect_uri=${context.callbackUrl}`
                + `&state=${context.ticket}`
                + `&scope=${context.scope.join(module.exports.definition.scopeDelimiter)}`;
        },

        requestAccessToken: async (context) => {
            const microsoftTenantId = encodeURIComponent(resolveTenant(context));

            const { authorizationCode } = context;
            const url = `https://login.microsoftonline.com/${microsoftTenantId}/oauth2/v2.0/token`;
            const clientId = encodeURIComponent(context.clientId);
            const clientSecret = encodeURIComponent(context.clientSecret);
            const tokenRequestData = `client_id=${clientId}`
                + `&client_secret=${clientSecret}`
                + `&code=${encodeURIComponent(authorizationCode)}`
                + '&grant_type=authorization_code'
                + `&redirect_uri=${encodeURIComponent(context.callbackUrl)}`;

            const options = {
                url,
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                data: tokenRequestData
            };
            const { data } = await context.httpRequest(options);

            const accessTokenExpDate = new Date();
            accessTokenExpDate.setTime(accessTokenExpDate.getTime() + (data.expires_in * 1000));

            return {
                accessToken: data.access_token,
                refreshToken: data.refresh_token,
                accessTokenExpDate
            };
        },

        refreshAccessToken: async (context) => {
            const microsoftTenantId = encodeURIComponent(resolveTenant(context));

            const url = `https://login.microsoftonline.com/${microsoftTenantId}/oauth2/v2.0/token`;
            const clientId = encodeURIComponent(context.clientId);
            const clientSecret = encodeURIComponent(context.clientSecret);
            const tokenRequestData = `client_id=${clientId}`
                + `&client_secret=${clientSecret}`
                + '&grant_type=refresh_token'
                + `&refresh_token=${context.refreshToken}`;

            const options = {
                url,
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                data: tokenRequestData
            };
            const { data } = await context.httpRequest(options);

            const accessTokenExpDate = new Date();
            accessTokenExpDate.setTime(accessTokenExpDate.getTime() + (data.expires_in * 1000));

            return {
                accessToken: data.access_token,
                accessTokenExpDate,
                refreshToken: data.refresh_token
            };
        },

        accountNameFromProfileInfo: (context) => {
            const { profileInfo } = context;
            return profileInfo.displayName.trim() || profileInfo.userPrincipalName.trim() || profileInfo.id;
        },

        emailFromProfileInfo: 'mail',

        requestProfileInfo: 'https://graph.microsoft.com/v1.0/me',

        validateAccessToken: {
            method: 'GET',
            url: 'https://graph.microsoft.com/v1.0/me',
            auth: {
                bearer: '{{accessToken}}'
            }
        }
    }
};
