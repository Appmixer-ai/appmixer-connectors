'use strict';

const lib = require('./lib');

// Clockify authenticates API requests with a personal API key in the X-Api-Key header. Clockify has
// no OAuth for its public REST API (add-ons get a per-installation X-Addon-Token from the CAKE.com
// Marketplace instead), so an API key is the only way to connect. The region picks one of the fixed
// Clockify hosts (lib.apiOrigin), so the key is never sent anywhere else.
module.exports = {

    type: 'apiKey',

    definition: {

        auth: {
            region: {
                type: 'select',
                name: 'Region',
                tooltip: 'The data region of your Clockify workspace. Choose <b>Global</b> unless your workspace is hosted in a specific region (Workspace settings show the region).',
                options: [
                    { label: 'Global (api.clockify.me)', value: 'global' },
                    { label: 'EU - Germany (euc1.clockify.me)', value: 'euc1' },
                    { label: 'USA (use2.clockify.me)', value: 'use2' },
                    { label: 'UK (euw2.clockify.me)', value: 'euw2' },
                    { label: 'AU (apse2.clockify.me)', value: 'apse2' }
                ]
            },
            apiKey: {
                type: 'password',
                name: 'API Key',
                tooltip: 'In Clockify open <i>Profile Settings &rarr; Advanced &rarr; Manage API keys</i>, generate a key and paste it here. A workspace on its own subdomain needs a key generated for that workspace.'
            }
        },

        accountNameFromProfileInfo: 'accountName',

        requestProfileInfo: async context => {

            const credentials = { region: context.region, apiKey: context.apiKey };
            const { data } = await lib.apiRequest(context, { path: '/v1/user' }, credentials);
            const user = data || {};
            return {
                id: user.id,
                name: user.name,
                email: user.email,
                activeWorkspace: user.activeWorkspace,
                defaultWorkspace: user.defaultWorkspace,
                accountName: user.email || user.name || 'Clockify'
            };
        },

        validate: async context => {

            const credentials = { region: context.region, apiKey: context.apiKey };
            try {
                await lib.apiRequest(context, { path: '/v1/user' }, credentials);
            } catch (err) {
                const status = err.response && err.response.status;
                if (status === 401 || status === 403) {
                    throw new Error('Invalid Clockify API key for the selected region.');
                }
                throw err;
            }
            return true;
        }
    }
};
