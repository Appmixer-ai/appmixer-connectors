'use strict';

const lib = require('./lib');

// lemlist has no OAuth for third-party apps: the API takes an API key, sent as HTTP Basic auth with an
// empty username (lib.authHeaders). Requests always go to https://api.lemlist.com.
module.exports = {

    type: 'apiKey',

    definition: {

        auth: {
            apiKey: {
                type: 'password',
                name: 'API Key',
                tooltip: 'In lemlist, click your profile picture (bottom left), then <i>Settings &rarr; Integrations</i> and <i>Generate a new API key</i>. The key is shown only once. It acts as the user who created it, with the permissions of that user (webhook triggers need <i>Edit integrations</i>).'
            }
        },

        accountNameFromProfileInfo: 'accountName',

        requestProfileInfo: async context => {

            const { data } = await lib.apiRequest(context, { path: '/team' }, context.apiKey);
            const team = data || {};
            return {
                id: team['_id'],
                name: team.name,
                accountName: 'lemlist' + (team.name ? ' - ' + team.name : '')
            };
        },

        validate: async context => {

            try {
                await lib.apiRequest(context, { path: '/team' }, context.apiKey);
            } catch (err) {
                const status = err.response && err.response.status;
                if (status === 401 || status === 403 || status === 404) {
                    throw new Error('Invalid lemlist API key.');
                }
                throw err;
            }
            return true;
        }
    }
};
