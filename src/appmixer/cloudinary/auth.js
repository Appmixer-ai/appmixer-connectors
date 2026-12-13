'use strict';

const lib = require('./lib');

// Cloudinary has no OAuth for its Admin and Upload APIs: requests are authenticated with HTTP Basic
// auth from an API key and secret of a product environment (Console → Settings → API Keys).
// https://cloudinary.com/documentation/admin_api_overview
// The cloud name becomes part of every request path and the region picks the data center origin;
// both are checked by lib.apiBaseUrl before any request, so the secret is never sent elsewhere.
module.exports = {

    type: 'apiKey',

    definition: {

        auth: {
            cloudName: {
                type: 'text',
                name: 'Cloud Name',
                tooltip: 'The cloud name of your product environment, shown at the top of the <a href="https://console.cloudinary.com/app/settings/api-keys" target="_blank">API Keys</a> page of the Cloudinary Console.'
            },
            apiKey: {
                type: 'text',
                name: 'API Key',
                tooltip: 'In the Cloudinary Console go to <b>Settings → API Keys</b> and copy an API key, or create one with <b>Generate New API Key</b>.'
            },
            apiSecret: {
                type: 'password',
                name: 'API Secret',
                tooltip: 'The API secret of the same API key (Settings → API Keys, click the eye icon to reveal it).'
            },
            region: {
                type: 'select',
                name: 'Region',
                tooltip: 'The data center of your account. Keep <b>US</b> unless Cloudinary set up your account in the Europe or Asia Pacific data center (an Enterprise option).',
                options: [
                    { label: 'US (api.cloudinary.com)', value: 'us' },
                    { label: 'Europe (api-eu.cloudinary.com)', value: 'eu' },
                    { label: 'Asia Pacific (api-ap.cloudinary.com)', value: 'ap' }
                ]
            }
        },

        accountNameFromProfileInfo: 'accountName',

        requestProfileInfo: async context => {

            const credentials = {
                cloudName: context.cloudName,
                apiKey: context.apiKey,
                apiSecret: context.apiSecret,
                region: context.region
            };
            const { data } = await lib.apiRequest(context, { path: '/config' }, credentials);
            const cloudName = (data && data.cloud_name) || context.cloudName;
            const keySuffix = String(context.apiKey || '').slice(-4);
            return {
                cloudName,
                apiKey: '…' + keySuffix,
                accountName: cloudName + ' (API key …' + keySuffix + ')'
            };
        },

        validate: async context => {

            const credentials = {
                cloudName: context.cloudName,
                apiKey: context.apiKey,
                apiSecret: context.apiSecret,
                region: context.region
            };
            try {
                await lib.apiRequest(context, { path: '/config' }, credentials);
            } catch (err) {
                const status = err.response && err.response.status;
                if (status === 401 || status === 403 || status === 404) {
                    throw new Error('Cloudinary rejected the cloud name, API key or API secret for the selected region.');
                }
                throw err;
            }
            return true;
        }
    }
};
