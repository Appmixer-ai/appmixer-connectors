'use strict';

const lib = require('./lib');

// Channex authenticates every request with the "user-api-key" header. There is no OAuth. The API
// runs on two servers (Production and Staging); the account form picks one and every request is
// built from that fixed origin (lib.apiOrigin), so the key is never sent anywhere else.
module.exports = {

    type: 'apiKey',

    definition: {

        auth: {
            environment: {
                type: 'select',
                name: 'Environment',
                tooltip: 'The Channex server of your account: <b>Production</b> (app.channex.io) or <b>Staging</b> (staging.channex.io, the free test server).',
                options: [
                    { label: 'Production (app.channex.io)', value: 'production' },
                    { label: 'Staging (staging.channex.io)', value: 'staging' }
                ]
            },
            apiKey: {
                type: 'password',
                name: 'API Key',
                tooltip: 'Create an API key in Channex under <i>Organization &rarr; API Keys</i> (<a href="https://docs.channex.io/application-documentation/api-key-access" target="_blank">how to</a>) and paste it here. Do not restrict the key to IP addresses: Appmixer has no fixed IP. On Production, API keys need an active Channex subscription.'
            }
        },

        accountNameFromProfileInfo: 'accountName',

        requestProfileInfo: async context => {

            const credentials = { environment: context.environment, apiKey: context.apiKey };
            const { data } = await lib.apiRequest(context, { path: '/whoami' }, credentials);
            const user = (data && data.data && data.data.attributes) || {};
            const environment = context.environment || 'production';
            return {
                id: user.id,
                name: user.name,
                email: user.email,
                environment,
                accountName: (user.email || user.name || 'Channex') + ' (' + environment + ')'
            };
        },

        validate: async context => {

            const credentials = { environment: context.environment, apiKey: context.apiKey };
            try {
                await lib.apiRequest(context, { path: '/whoami' }, credentials);
            } catch (err) {
                const status = err.response && err.response.status;
                if (status === 401 || status === 403) {
                    throw new Error('Invalid Channex API key for the selected environment.');
                }
                throw err;
            }
            return true;
        }
    }
};
