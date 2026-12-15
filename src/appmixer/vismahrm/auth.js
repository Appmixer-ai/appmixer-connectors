'use strict';

const lib = require('./lib');

// Visma Connect, client credentials of a service application, one token per tenant
// (https://docs.connect.visma.com/docs/service-applications). The app is registered once on the Visma
// Developer Portal; its client ID and secret live in the service configuration of appmixer:vismahrm
// (Back Office), never in the account. A customer's Integration Administrator authorises the app for
// their tenant (apps.visma.com). Because the app is shared, a tenant ID alone would let any user read any
// authorised tenant: the Appmixer administrator lists each connected tenant with its own connection key
// in the service configuration (tenantKeys), gives the key only to that customer, and the account needs
// both. lib.getAccessToken checks the pair before any token is requested.
module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            tenantId: {
                type: 'text',
                name: 'Tenant ID',
                tooltip: 'The Visma tenant ID of your company. Your Integration Administrator must first authorise the Appmixer app for this tenant at <a href="https://apps.visma.com/myapps" target="_blank">apps.visma.com</a> (with the invitation code you received from us).'
            },
            connectionKey: {
                type: 'password',
                name: 'Connection Key',
                tooltip: 'The connection key your Appmixer administrator issued for this tenant, together with the invitation code. It proves the account belongs to your company.'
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

            // The tenant's connection key (checked in getAccessToken before any token is requested), a
            // fresh token for the tenant, then one cheap read: proves the tenant authorised the app and the
            // read scope is granted.
            await lib.getAccessToken(context, { force: true });
            await lib.request(context, { path: '/employees', params: { 'page-size': 1, fields: '(id)' } });
            return true;
        }
    }
};
