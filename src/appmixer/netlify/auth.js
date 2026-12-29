'use strict';

const lib = require('./lib');

// Netlify personal access token, sent as "Authorization: Bearer <token>". The token is created
// in Netlify under User settings → Applications → Personal access tokens. The account is
// identified with GET /api/v1/user.
module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            apiKey: {
                type: 'password',
                name: 'Personal Access Token',
                tooltip: 'In Netlify open <b>User settings → Applications → Personal access tokens</b> and select <b>New access token</b>. If your team uses SAML single sign-on, tick <i>Allow access to my SAML-based Netlify team</i>.'
            }
        },

        accountNameFromProfileInfo: 'email',

        requestProfileInfo: async (context) => {

            const user = await lib.request(context, { path: '/user' });
            return { id: user.id, email: user.email, full_name: user.full_name };
        },

        validate: async (context) => {

            await lib.request(context, { path: '/user' });
            return true;
        }
    }
};
