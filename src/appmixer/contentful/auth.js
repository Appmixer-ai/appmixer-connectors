'use strict';

const lib = require('./lib');

// Contentful personal access tokens (CMA tokens):
// https://www.contentful.com/developers/docs/references/authentication/
// A token is created in the web app under Settings > CMA tokens (or Account settings > Tokens)
// and acts with the permissions of the user who created it. It is sent as
// "Authorization: Bearer <token>" to the Content Management API. Tokens do not expire unless
// revoked.
// The account is bound to one space: the components read and write entries, assets and content
// types of that space. Spaces with EU data residency use api.eu.contentful.com.
// OAuth is not used: Contentful documents only the implicit grant for OAuth apps (the token comes
// back in the URL fragment), which a server-side connector cannot complete.

const getSpace = async (context) => {

    // lib.apiOrigin() and lib.checkSpaceId() throw before the request when the values are invalid.
    const url = lib.apiOrigin(context.region) + '/spaces/' + lib.checkSpaceId(context.spaceId);
    try {
        return await context.httpRequest({
            method: 'GET',
            url,
            headers: lib.authHeaders(context)
        });
    } catch (err) {
        const status = err.response && err.response.status;
        if (status === 401) {
            throw new Error('Contentful rejected the access token. Create a personal access token under Settings > CMA tokens.');
        }
        if (status === 404 || status === 403) {
            throw new Error(
                'The access token cannot open the space "' + context.spaceId + '". Check the Space ID ' +
                '(Settings > General settings) and the region of the space.'
            );
        }
        throw err;
    }
};

module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            accessToken: {
                type: 'password',
                name: 'Personal Access Token',
                tooltip: 'A Content Management API token. In Contentful, go to Settings > CMA tokens and click Create personal access token.'
            },
            spaceId: {
                type: 'text',
                name: 'Space ID',
                tooltip: 'The ID of the space to work in, from Settings > General settings of the space (e.g. <b>yadj1kx9rmg0</b>).'
            },
            region: {
                type: 'select',
                name: 'Region',
                tooltip: 'Where the space is hosted. Leave the default unless your organization uses EU data residency.',
                options: [
                    { label: 'Default (api.contentful.com)', value: 'us' },
                    { label: 'EU data residency (api.eu.contentful.com)', value: 'eu' }
                ]
            }
        },

        accountNameFromProfileInfo: 'name',

        requestProfileInfo: async (context) => {

            const { data } = await getSpace(context);
            return {
                name: ((data && data.name) || 'Contentful') + ' (' + context.spaceId + ')',
                spaceId: context.spaceId
            };
        },

        validate: async (context) => {

            await getSpace(context);
            return true;
        }
    }
};
