'use strict';

const assert = require('assert');
const auth = require('../../auth');

class InvalidTokenError extends Error {}

// The engine treats an error as a rejected token when its statusCode (or the HTTP
// client's response.status) is 400/401/403, or when it is an InvalidTokenError.
function isRejectedToken(err) {

    const status = err.statusCode ?? err.response?.status;
    return err instanceof InvalidTokenError || [400, 401, 403].includes(status);
}

function httpError(status, data) {

    const err = new Error(`Request failed with status code ${status}`);
    err.response = { status, data };
    return err;
}

function mockContext(answer) {

    const context = {
        accessToken: 'access-token',
        InvalidTokenError,
        requests: [],
        httpRequest: {
            get: async (url) => {
                context.requests.push(url);
                if (answer instanceof Error) throw answer;
                return answer;
            }
        }
    };
    return context;
}

describe('WhatsApp auth: validateAccessToken', () => {

    const { validateAccessToken } = auth.definition;

    it('passes for a valid token', async () => {

        const context = mockContext({ status: 200, data: { id: '123', name: 'User' } });
        await validateAccessToken(context);
        assert.strictEqual(context.requests.length, 1);
        assert.ok(context.requests[0].startsWith('https://graph.facebook.com/'));
        assert.ok(context.requests[0].includes('/me?access_token=access-token'));
    });

    it('throws a rejected-token error on HTTP 400 with Meta error code 190', async () => {

        const context = mockContext(httpError(400, {
            error: {
                message: 'Invalid OAuth access token - Cannot parse access token',
                type: 'OAuthException',
                code: 190
            }
        }));
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(err instanceof InvalidTokenError);
            assert.ok(isRejectedToken(err));
            assert.strictEqual(err.message, 'Invalid OAuth access token - Cannot parse access token');
            return true;
        });
    });

    it('throws a rejected-token error on HTTP 401', async () => {

        const context = mockContext(httpError(401, {}));
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(isRejectedToken(err));
            return true;
        });
    });

    it('sets statusCode 401 when the engine has no InvalidTokenError', async () => {

        const context = mockContext(httpError(400, { error: { message: 'Session expired', code: 190 } }));
        delete context.InvalidTokenError;
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.strictEqual(err.statusCode, 401);
            return true;
        });
    });

    it('throws on HTTP 503, but not as a rejected token', async () => {

        const context = mockContext(httpError(503, { error: { message: 'Service temporarily unavailable', code: 2 } }));
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(!isRejectedToken(err));
            assert.strictEqual(err.statusCode, 503);
            return true;
        });
    });

    it('throws on a 4xx rate limit (code 4), but not as a rejected token', async () => {

        const context = mockContext(httpError(400, {
            error: { message: 'Application request limit reached', type: 'OAuthException', code: 4 }
        }));
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(!isRejectedToken(err));
            assert.strictEqual(err.message, 'Application request limit reached');
            return true;
        });
    });

    it('throws on a network failure, but not as a rejected token', async () => {

        const err = new Error('socket hang up');
        err.code = 'ECONNRESET';
        const context = mockContext(err);
        await assert.rejects(() => validateAccessToken(context), (thrown) => {
            assert.ok(!isRejectedToken(thrown));
            return true;
        });
    });
});
