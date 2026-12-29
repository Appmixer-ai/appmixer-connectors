'use strict';

const lib = require('./lib');

// Seam workspace API key, sent as "Authorization: Bearer <key>".
// A key belongs to exactly one workspace and decides sandbox or production, so one account is
// one Seam workspace. The account name says which one: "<workspace name> (sandbox)" for a sandbox.
// https://www.seam.co/docs/core-concepts/authentication/api-keys.md
async function getWorkspace(context) {

    const { data } = await context.httpRequest({
        method: 'POST',
        url: lib.API_BASE_URL + '/workspaces/get',
        headers: { 'Authorization': 'Bearer ' + context.apiKey },
        data: {}
    });
    return data.workspace;
}

module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            apiKey: {
                type: 'password',
                name: 'API Key',
                tooltip: 'Create an API key in Seam Console: <b>Developer</b> &gt; <b>API Keys</b> &gt; <b>Add API Key</b>. A key belongs to one workspace; sandbox keys contain "test". See <a href="https://www.seam.co/docs/core-concepts/authentication/api-keys" target="_blank">API keys</a>.'
            }
        },

        accountNameFromProfileInfo: 'name',

        requestProfileInfo: async (context) => {

            const workspace = await getWorkspace(context);
            return {
                workspace_id: workspace.workspace_id,
                is_sandbox: workspace.is_sandbox,
                name: workspace.is_sandbox ? workspace.name + ' (sandbox)' : workspace.name
            };
        },

        validate: async (context) => {

            await getWorkspace(context);
            return true;
        }
    }
};
