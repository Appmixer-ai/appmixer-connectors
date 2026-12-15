'use strict';

const lib = require('./lib');

// Visma Connect, client credentials of a service application, one token per tenant
// (https://docs.connect.visma.com/docs/service-applications). The app is registered once on the Visma
// Developer Portal; its client ID and secret live in the service configuration of appmixer:vismahrm
// (Back Office), never in the account. A customer's Integration Administrator authorises the app for
// their tenant (apps.visma.com), and the user connects the account with that tenant ID only.
module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            tenantId: {
                type: 'text',
                name: 'Tenant ID',
                tooltip: 'The Visma tenant ID of your company. Your Integration Administrator must first authorise the Appmixer app for this tenant at <a href="https://apps.visma.com/myapps" target="_blank">apps.visma.com</a> (with the invitation code you received from us).'
            }
        },

        accountNameFromProfileInfo: 'name',

        requestProfileInfo: async (context) => {

            // The Employee API has no company name (GET /companySettings carries none): the tenant ID
            // names the account.
            const { tenantId } = lib.credentials(context);
            return { name: 'Visma HR ' + tenantId };
        },

        validate: async (context) => {

            // A fresh token for the tenant, then one cheap read: proves the tenant authorised the app and
            // the read scope is granted.
            await lib.getAccessToken(context, { force: true });
            await lib.request(context, { path: '/employees', params: { 'page-size': 1, fields: '(id)' } });
            return true;
        }
    }
};
