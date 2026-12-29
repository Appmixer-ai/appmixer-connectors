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

        optionalScope: [
            'crm.objects.custom.read',
            'crm.objects.leads.read',
            'crm.objects.leads.write'
        ],

        scopeDelimiter: ' ',

        authUrl: context => {

            const { scopeDelimiter, optionalScope } = module.exports.definition;

            const params = new URLSearchParams({
                client_id: context.clientId,
                redirect_uri: context.callbackUrl,
                scope: context.scope.join(scopeDelimiter),
                state: context.ticket,
                response_type: 'code'
            });

            if (optionalScope && optionalScope.length > 0) {
                params.set('optional_scope', optionalScope.join(scopeDelimiter));
            }

            return 'https://app.hubspot.com/oauth/authorize?' + params.toString();
        },

        requestAccessToken: 'https://api.hubapi.com/oauth/v1/token',

        // The token-info response also holds the access token itself (`token`, `signed_access_token`).
        // profileInfo is stored unencrypted and returned by GET /accounts, so keep only the fields we use:
        // `user` names the account, `hub_id` is read by BaseSubscriptionComponent.js and commons.js.
        requestProfileInfo: async (context) => {

            const { data } = await context.httpRequest({
                method: 'GET',
                url: `https://api.hubapi.com/oauth/v1/access-tokens/${encodeURIComponent(context.accessToken)}`,
                headers: {
                    'Authorization': `Bearer ${context.accessToken}`,
                    'User-Agent': 'AppMixer'
                }
            });

            return {
                user: data.user,
                user_id: data.user_id,
                hub_id: data.hub_id,
                hub_domain: data.hub_domain,
                app_id: data.app_id
            };
        },

        refreshAccessToken: 'https://api.hubapi.com/oauth/v1/token',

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
