'use strict';

module.exports = {
    type: 'apiKey',

    definition: {
        tokenType: 'authentication-token',

        auth: {
            apiKey: {
                type: 'text',
                name: 'Root Key',
                tooltip: 'Your Unkey root key from the dashboard. Found at https://app.unkey.com/settings/root-keys'
            }
        },

        accountNameFromProfileInfo: 'name',

        requestProfileInfo: async (context) => {
            // Unkey has no profile endpoint. profileInfo is stored unencrypted and returned
            // by GET /accounts, so it must never contain the root key - only a masked name.
            // The name format must stay 'unkey_***' + last 4 characters: core matches an
            // existing account by name, so a reconnect overwrites the old profileInfo.
            const apiKey = String(context.apiKey || '');
            return {
                name: `unkey_***${apiKey.slice(-4)}`
            };
        },

        validate: async (context) => {
            // Test the API key by listing roles (limited to 1)
            await context.httpRequest({
                method: 'POST',
                url: 'https://api.unkey.com/v2/permissions.listRoles',
                headers: {
                    'Authorization': `Bearer ${context.apiKey}`,
                    'Content-Type': 'application/json'
                },
                data: {
                    limit: 1
                }
            });
            return true;
        }
    }
};
