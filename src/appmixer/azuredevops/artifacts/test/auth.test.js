'use strict';

const assert = require('assert');
const auth = require('../../auth');

class InvalidTokenError extends Error {}

// Auth-module context: context.httpRequest resolves with the response (body in `data`)
// or rejects like axios for a non-2xx status.
function mockContext(handler) {

    const context = {
        accessToken: 'access-token',
        InvalidTokenError,
        requests: [],
        httpRequest: async (options) => {
            context.requests.push(options);
            return handler(options);
        }
    };
    return context;
}

describe('Azure DevOps auth: validateAccessToken', () => {

    const { validateAccessToken } = auth.definition();

    it('throws InvalidTokenError for the sign-in page (HTTP 203 with HTML)', async () => {

        const context = mockContext(() => ({
            status: 203,
            headers: { 'content-type': 'text/html; charset=utf-8' },
            data: '<!DOCTYPE html><html><head><title>Azure DevOps Services | Sign In</title></head><body></body></html>'
        }));
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(err instanceof InvalidTokenError);
            assert.match(err.message, /203/);
            return true;
        });
        assert.strictEqual(context.requests[0].url,
            'https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1');
        assert.strictEqual(context.requests[0].headers.Authorization, 'Bearer access-token');
    });

    it('passes for a profile', async () => {

        const context = mockContext(() => ({
            status: 200,
            data: {
                id: '9e5b2c1a-0000-0000-0000-000000000000',
                displayName: 'Jane Doe',
                emailAddress: 'jane@example.com'
            }
        }));
        await validateAccessToken(context);
        assert.strictEqual(context.requests.length, 1);
    });

    it('does not turn a 503 into InvalidTokenError', async () => {

        const upstream = new Error('Request failed with status code 503');
        upstream.response = { status: 503, data: 'Service Unavailable' };
        const context = mockContext(() => {
            throw upstream;
        });
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(!(err instanceof InvalidTokenError));
            assert.strictEqual(err, upstream);
            return true;
        });
    });

    it('does not turn a network failure into InvalidTokenError', async () => {

        const upstream = new Error('getaddrinfo ENOTFOUND app.vssps.visualstudio.com');
        upstream.code = 'ENOTFOUND';
        const context = mockContext(() => {
            throw upstream;
        });
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.strictEqual(err, upstream);
            return true;
        });
    });
});
