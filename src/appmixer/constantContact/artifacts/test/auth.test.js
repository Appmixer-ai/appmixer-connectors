'use strict';

const assert = require('assert');
const auth = require('../../auth');

class InvalidTokenError extends Error {}

// The engine's rule: a statusCode (or axios response.status) of 400/401/403,
// or an InvalidTokenError, means a rejected token. The return value is ignored.
function isRejectedToken(err) {

    if (err instanceof InvalidTokenError) return true;
    const status = err.statusCode || err.response?.status;
    return [400, 401, 403].includes(status);
}

function httpError(status, data) {

    const err = new Error(`Request failed with status code ${status}`);
    err.response = { status, data };
    return err;
}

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

describe('Constant Contact auth: validateAccessToken', () => {

    const { validateAccessToken } = auth.definition;

    it('throws a rejected-token error on a 401', async () => {

        const context = mockContext(() => {
            throw httpError(401, [{ error_key: 'unauthorized', error_message: 'Unauthorized' }]);
        });
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(isRejectedToken(err), 'a 401 must be seen as a rejected token');
            return true;
        });
        assert.strictEqual(context.requests[0].url, 'https://api.cc.email/v3/account/summary');
        assert.strictEqual(context.requests[0].headers.Authorization, 'Bearer access-token');
    });

    it('throws on a 503, but not as a rejected token', async () => {

        const context = mockContext(() => {
            throw httpError(503, 'Service Unavailable');
        });
        await assert.rejects(() => validateAccessToken(context), (err) => {
            assert.ok(!isRejectedToken(err), 'a 503 must not be seen as a rejected token');
            assert.strictEqual(err.response.status, 503);
            return true;
        });
    });

    it('passes for a valid token', async () => {

        const context = mockContext(() => ({ status: 200, data: { contact_email: 'user@example.com' } }));
        await validateAccessToken(context);
        assert.strictEqual(context.requests.length, 1);
    });
});
