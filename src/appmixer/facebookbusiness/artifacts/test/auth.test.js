'use strict';

const assert = require('assert');
const auth = require('../../auth');

class InvalidTokenError extends Error {}

// Engine rule: 400/401/403 in statusCode or response.status, or InvalidTokenError, means a rejected token.
function isRejectedToken(err) {

    const status = err.statusCode ?? err.response?.status;
    return err instanceof InvalidTokenError || [400, 401, 403].includes(status);
}

function httpError(status, data) {

    const err = new Error(`Request failed with status code ${status}`);
    err.response = { status, data };
    return err;
}

function mockContext(getImpl) {

    const context = {
        accessToken: 'access-token',
        InvalidTokenError,
        requests: [],
        httpRequest: {
            get: async (url) => {
                context.requests.push(url);
                return getImpl(url);
            }
        }
    };
    return context;
}

describe('facebookbusiness auth: validateAccessToken', () => {

    const { validateAccessToken } = auth.definition;

    it('passes for a valid token', async () => {

        const context = mockContext(() => ({ status: 200, data: { id: '1', name: 'User' } }));
        await validateAccessToken(context);
        assert.strictEqual(context.requests.length, 1);
        assert.ok(context.requests[0].startsWith('https://graph.facebook.com/v25.0/me?access_token=access-token'));
    });

    it('throws InvalidTokenError on HTTP 400 with error code 190', async () => {

        const context = mockContext(() => {
            throw httpError(400, {
                error: { message: 'Invalid OAuth access token - Cannot parse access token', type: 'OAuthException', code: 190 }
            });
        });
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(err instanceof InvalidTokenError);
            assert.ok(isRejectedToken(err));
            assert.strictEqual(err.message, 'Invalid OAuth access token - Cannot parse access token');
            return true;
        });
    });

    it('treats HTTP 401 as a rejected token', async () => {

        const context = mockContext(() => {
            throw httpError(401, {});
        });
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(isRejectedToken(err));
            return true;
        });
    });

    it('throws on HTTP 503, but not as a rejected token', async () => {

        const context = mockContext(() => {
            throw httpError(503, 'Service Unavailable');
        });
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(!isRejectedToken(err));
            assert.match(err.message, /503/);
            return true;
        });
    });

    it('throws on a rate limit (HTTP 400, code 4), but not as a rejected token', async () => {

        const context = mockContext(() => {
            throw httpError(400, {
                error: { message: '(#4) Application request limit reached', type: 'OAuthException', code: 4 }
            });
        });
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(!isRejectedToken(err));
            assert.strictEqual(err.code, 4);
            assert.match(err.message, /Application request limit reached/);
            return true;
        });
    });

    it('throws on a network failure, but not as a rejected token', async () => {

        const context = mockContext(() => {
            const err = new Error('socket hang up');
            err.code = 'ECONNRESET';
            throw err;
        });
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(!isRejectedToken(err));
            return true;
        });
    });
});
