'use strict';

const assert = require('assert');
const auth = require('../../auth');

class InvalidTokenError extends Error {}

// Auth-module context: context.httpRequest resolves with the response, the body in `data`.
function mockContext(response) {

    const context = {
        accessToken: 'access-token',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        InvalidTokenError,
        requests: [],
        httpRequest: async (options) => {
            context.requests.push(options);
            return response;
        }
    };
    return context;
}

describe('Canva auth: validateAccessToken', () => {

    const { validateAccessToken } = auth.definition;

    it('throws InvalidTokenError when introspection answers 200 with active: false', async () => {

        const context = mockContext({ status: 200, data: { active: false } });
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(err instanceof InvalidTokenError);
            return true;
        });
        const request = context.requests[0];
        assert.strictEqual(request.method, 'POST');
        assert.strictEqual(request.url, 'https://api.canva.com/rest/v1/oauth/introspect');
        assert.strictEqual(request.data.token, 'access-token');
        assert.strictEqual(
            request.headers.Authorization,
            'Basic ' + Buffer.from('client-id:client-secret').toString('base64')
        );
    });

    it('passes when introspection answers active: true', async () => {

        const context = mockContext({
            status: 200,
            data: { active: true, scope: 'profile:read', client: 'client-id', exp: 1735000000 }
        });
        await validateAccessToken(context);
        assert.strictEqual(context.requests.length, 1);
    });

    it('lets an HTTP error of the introspection call propagate unchanged', async () => {

        const httpError = Object.assign(new Error('Service Unavailable'), { response: { status: 503 } });
        const context = mockContext();
        context.httpRequest = async () => { throw httpError; };
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.strictEqual(err, httpError);
            return true;
        });
    });
});
