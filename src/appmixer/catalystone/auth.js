'use strict';

const lib = require('./lib');

// CatalystOne Developer Platform, machine-to-machine: an admin creates a Client Configuration in
// Manage Integrations (client ID + secret, granted resources and scopes). The connector exchanges
// them for a one-hour access token (client credentials grant, no refresh token); the engine calls
// validate() again shortly before the token expires.
// https://developer.catalystone.com/authentication
module.exports = {

    type: 'pwd',

    definition: {

        auth: {
            clientId: {
                type: 'text',
                name: 'Client ID',
                tooltip: 'Client ID of a <b>Client Configuration</b> (machine-to-machine) created in CatalystOne <b>Manage Integrations</b>.'
            },
            clientSecret: {
                type: 'password',
                name: 'Client Secret',
                tooltip: 'Client secret generated for the Client Configuration.'
            },
            scope: {
                type: 'text',
                name: 'Scopes',
                tooltip: 'Optional. Space-separated scopes to request, for example <code>scim.read jobrequisition.read</code>. Every scope must be granted to the Client Configuration and allowed for the client credentials flow, otherwise the token request fails with <code>invalid_scope</code>. Leave empty to request none explicitly.'
            }
        },

        accountNameFromProfileInfo: context => {

            const clientId = String(context.clientId || '');
            const short = clientId.length > 10 ? clientId.slice(0, 4) + '…' + clientId.slice(-4) : clientId;
            return `CatalystOne client ${short}`;
        },

        validate: async context => {

            return lib.requestAccessToken(context, {
                clientId: context.clientId,
                clientSecret: context.clientSecret,
                scope: context.scope
            });
        }
    }
};
