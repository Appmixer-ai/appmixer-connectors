'use strict';

const lib = require('./lib');

// BambooHR API key authentication: https://documentation.bamboohr.com/docs/getting-started
// A user creates a key in BambooHR: their name (lower left) > API Keys > Add New Key. The key is
// sent with HTTP Basic auth as the user name and any string as the password, and it acts with the
// access level of that user. The company domain (acme for acme.bamboohr.com) forms the host;
// lib.serviceOrigin() allowlists it.

const maskKey = (apiKey) => {

    const key = String(apiKey || '').trim();
    return key.length > 8 ? `${key.slice(0, 4)}…${key.slice(-4)}` : '****';
};

const explain = (err) => {

    const status = err.response && err.response.status;
    if (status === 401) {
        return new Error('BambooHR rejected the API key (401). Copy it again from BambooHR: your name (lower left) > API Keys.');
    }
    if (status === 403) {
        return new Error(
            'BambooHR refused the request (403). The API key has no API access, or BambooHR disabled API access '
            + 'for a while after repeated invalid keys.'
        );
    }
    if (status === 404) {
        return new Error(
            'No BambooHR company at this domain (404). Enter the subdomain of your BambooHR URL, e.g. "acme" '
            + 'for https://acme.bamboohr.com.'
        );
    }
    return err;
};

module.exports = {

    type: 'apiKey',

    definition: {

        tokenType: 'authentication-token',

        auth: {
            companyDomain: {
                type: 'text',
                name: 'Company Domain',
                tooltip: 'The subdomain of your BambooHR URL: for <i>https://acme.bamboohr.com</i> enter <b>acme</b>.'
            },
            apiKey: {
                type: 'password',
                name: 'API Key',
                tooltip: 'In BambooHR, click your name (lower left) > <i>API Keys</i> > <i>Add New Key</i>. '
                    + 'The connector acts with the access level of the user who owns the key.'
            }
        },

        accountNameFromProfileInfo: 'name',

        // The key's own employee record (ID 0 = the caller) names the account; a key of a user
        // without an employee record falls back to the host and the masked key.
        requestProfileInfo: async (context) => {

            const origin = lib.serviceOrigin(context.companyDomain);
            const host = origin.replace('https://', '');
            const apiKey = maskKey(context.apiKey);
            try {
                const { data } = await context.httpRequest({
                    method: 'GET',
                    url: `${origin}/api/v1/employees/0`,
                    params: { fields: 'firstName,lastName,workEmail' },
                    headers: { 'Accept': 'application/json', ...lib.authHeaders(context.apiKey) }
                });
                const name = [data && data.firstName, data && data.lastName].filter(Boolean).join(' ');
                if (name) {
                    return { name: `${name} (${host})`, email: data.workEmail, apiKey };
                }
            } catch (err) {
                // No employee record for the key's user: name the account by host and key.
            }
            return { name: `${host} (${apiKey})`, apiKey };
        },

        // One cheap read every user may do: the first employee of the list.
        validate: async (context) => {

            const origin = lib.serviceOrigin(context.companyDomain);
            try {
                await context.httpRequest({
                    method: 'GET',
                    url: `${origin}/api/v1/employees`,
                    params: { 'page[limit]': 1 },
                    headers: { 'Accept': 'application/json', ...lib.authHeaders(context.apiKey) }
                });
            } catch (err) {
                throw explain(err);
            }
            return true;
        }
    }
};
