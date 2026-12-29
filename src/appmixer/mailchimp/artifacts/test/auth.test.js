'use strict';

const assert = require('assert');
const auth = require('../../auth');

class InvalidTokenError extends Error {}

// Auth-module context: context.httpRequest resolves with the response, the body in `data`.
function mockContext(response) {

    const context = {
        accessToken: 'access-token',
        InvalidTokenError,
        requests: [],
        httpRequest: async (options) => {
            context.requests.push(options);
            return response;
        }
    };
    return context;
}

describe('Mailchimp auth: validateAccessToken', () => {

    const { validateAccessToken } = auth.definition;

    it('throws InvalidTokenError when Mailchimp answers 200 with invalid_token', async () => {

        const context = mockContext({
            status: 200,
            data: { error: 'invalid_token', error_description: 'Unable to load login and user' }
        });
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(err instanceof InvalidTokenError);
            assert.strictEqual(err.message, 'Unable to load login and user');
            return true;
        });
        assert.strictEqual(context.requests[0].url, 'https://login.mailchimp.com/oauth2/metadata');
        assert.strictEqual(context.requests[0].headers.Authorization, 'OAuth access-token');
    });

    it('passes for a normal metadata answer', async () => {

        const context = mockContext({
            status: 200,
            data: { dc: 'us1', accountname: 'Example', login: { email: 'user@example.com' } }
        });
        await validateAccessToken(context);
        assert.strictEqual(context.requests.length, 1);
    });
});
