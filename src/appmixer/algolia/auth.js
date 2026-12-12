'use strict';

const lib = require('./lib');

// Algolia authenticates every request with two headers: x-algolia-application-id and
// x-algolia-api-key. There is no OAuth. The Application ID is also part of the API host
// (https://{appId}.algolia.net), so lib.checkApplicationId allowlists it before any request.
module.exports = {

    type: 'apiKey',

    definition: {

        auth: {
            applicationId: {
                type: 'text',
                name: 'Application ID',
                tooltip: 'Your Algolia Application ID, in the Algolia dashboard under <i>Account &rarr; API Keys</i> (<a href="https://dashboard.algolia.com/account/api-keys" target="_blank">open</a>).'
            },
            apiKey: {
                type: 'password',
                name: 'API Key',
                tooltip: 'The <b>Write API Key</b> (or a custom key with the ACLs <i>search, browse, addObject, deleteObject, deleteIndex, listIndexes, settings, editSettings</i>) from the same page. The Search-Only API Key cannot write records and is refused here.'
            }
        },

        accountNameFromProfileInfo: 'accountName',

        requestProfileInfo: async context => {

            const applicationId = lib.checkApplicationId(context.applicationId);
            const apiKey = String(context.apiKey || '');
            return {
                applicationId,
                apiKey: apiKey.length > 8 ? apiKey.slice(0, 4) + '...' + apiKey.slice(-4) : '****',
                accountName: 'Algolia ' + applicationId
            };
        },

        // GET /1/indexes needs the listIndexes ACL, which the Search-Only API Key does not have,
        // so a key that can only search is refused when the account is connected.
        validate: async context => {

            const credentials = { applicationId: context.applicationId, apiKey: context.apiKey };
            try {
                await lib.apiRequest(context, { path: '/1/indexes', params: { page: 0, hitsPerPage: 1 } }, credentials);
            } catch (err) {
                const status = err.response && err.response.status;
                if (status === 403) {
                    throw new Error('The API key cannot list indices (listIndexes ACL). Use the Write API Key or a '
                        + 'custom key with the ACLs search, browse, addObject, deleteObject, deleteIndex, listIndexes, '
                        + 'settings and editSettings - not the Search-Only API Key.');
                }
                if (status === 400 || status === 401) {
                    throw new Error('Invalid Algolia Application ID or API key.');
                }
                throw err;
            }
            return true;
        }
    }
};
