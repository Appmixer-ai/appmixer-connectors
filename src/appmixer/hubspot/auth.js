'use strict';

module.exports = {

    type: 'oauth2',

    definition: {

        accountNameFromProfileInfo: 'user',

        scope: [
            'oauth',
            'tickets',
            'automation',
            'e-commerce',
            'forms',
            'timeline',
            'media_bridge.read',
            'crm.lists.read',
            'crm.lists.write',
            'crm.objects.companies.write',
            'crm.objects.companies.read',
            'crm.objects.contacts.read',
            'crm.objects.contacts.write',
            'crm.objects.deals.read',
            'crm.objects.deals.write',
            'crm.objects.owners.read',
            'crm.schemas.companies.read',
            'crm.schemas.companies.write',
            'crm.schemas.contacts.read',
            'crm.schemas.contacts.write',
            'crm.schemas.custom.read',
            'crm.schemas.deals.read',
            'crm.schemas.deals.write',
            'sales-email-read'
        ],
        scopeDelimiter: ' ',

        authUrl: 'https://app.hubspot.com/oauth/authorize',

        // HubSpot turns the OAuth v1 endpoints off on February 16, 2027. The 2026-03 token endpoint takes
        // the same form-encoded parameters (the engine sends them in the body) and returns the same response.
        requestAccessToken: 'https://api.hubapi.com/oauth/2026-03/token',

        // Token introspection (2026-03) needs the app's client credentials; the token goes in the form body,
        // not in the URL. The response also holds the access token itself (`token`, `signed_access_token`).
        // profileInfo is stored unencrypted and returned by GET /accounts, so keep only the fields we use:
        // `user` names the account, `hub_id` is read by BaseSubscriptionComponent.js and commons.js.
        requestProfileInfo: async (context) => {

            const { data } = await context.httpRequest({
                method: 'POST',
                url: 'https://api.hubapi.com/oauth/2026-03/token/introspect',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'User-Agent': 'AppMixer'
                },
                data: new URLSearchParams({
                    client_id: context.clientId,
                    client_secret: context.clientSecret,
                    token: context.accessToken,
                    token_type_hint: 'access_token'
                }).toString()
            });

            if (data?.active === false) {
                throw new Error('HubSpot reports the access token as inactive.');
            }

            return {
                user: data.user,
                user_id: data.user_id,
                hub_id: data.hub_id,
                hub_domain: data.hub_domain,
                app_id: data.app_id
            };
        },

        refreshAccessToken: 'https://api.hubapi.com/oauth/2026-03/token',

        validateAccessToken: {
            method: 'GET',
            url: 'https://api.hubapi.com/integrations/v1/me',
            headers: {
                'Authorization': 'Bearer {{accessToken}}',
                'User-Agent': 'AppMixer'
            }
        }
    }
};
