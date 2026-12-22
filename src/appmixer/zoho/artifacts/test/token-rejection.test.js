const assert = require('assert');
const crmAuth = require('../../auth');
const biginAuth = require('../../bigin/auth');
const booksAuth = require('../../books/auth');

class InvalidTokenError extends Error {}

// How the engine tells a rejected token from a temporary failure (Service.isInvalidTokenError).
const isRejectedToken = err => err instanceof InvalidTokenError ||
    [400, 401, 403].includes(err?.statusCode) || [400, 401, 403].includes(err?.response?.status);

const httpError = (status, data) => {
    const err = new Error(`Request failed with status code ${status}`);
    err.response = { status, data };
    return err;
};

// Account of the EU data center. `api` answers API requests, `token` the token endpoint of the
// accounts server given; both return the response body or throw.
function mockContext({ api, token, ...rest } = {}) {

    const httpRequest = {
        create: () => async () => ({ data: api() }),
        post: async url => ({ data: token(new URL(url).origin) })
    };
    return {
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        profileInfo: { region: 'eu' },
        InvalidTokenError,
        httpRequest,
        ...rest
    };
}

const rejection = async promise => {
    try {
        await promise;
    } catch (err) {
        return err;
    }
    assert.fail('Expected an error.');
};

const fail = err => () => {
    throw err;
};

describe('Zoho rejected tokens', () => {

    for (const [name, { definition }] of [['CRM', crmAuth], ['Bigin', biginAuth], ['Books', booksAuth]]) {

        describe(name, () => {

            it('validateAccessToken: a 401 is a rejected token and keeps what Zoho said', async () => {

                const data = { code: 'INVALID_TOKEN', details: {}, message: 'invalid oauth token', status: 'error' };
                const err = await rejection(definition.validateAccessToken(
                    mockContext({ api: fail(httpError(401, data)) })
                ));
                assert.strictEqual(isRejectedToken(err), true);
                assert.strictEqual(err.code, 'INVALID_TOKEN');
                assert.strictEqual(err.message, 'invalid oauth token');
            });

            it('validateAccessToken: a 5xx or a timeout is not a rejected token', async () => {

                for (const failure of [
                    httpError(500, { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }),
                    httpError(502, '<html>Bad Gateway</html>'),
                    new Error('timeout of 6000ms exceeded')
                ]) {
                    const err = await rejection(definition.validateAccessToken(mockContext({ api: fail(failure) })));
                    assert.strictEqual(isRejectedToken(err), false, failure.message);
                }
            });

            it('refreshAccessToken: a 200 with invalid_code throws InvalidTokenError', async () => {

                const err = await rejection(definition.refreshAccessToken(
                    mockContext({ token: () => ({ error: 'invalid_code' }) })
                ));
                assert.ok(err instanceof InvalidTokenError);
                assert.match(err.message, /invalid_code/);
            });

            it('refreshAccessToken: an account without a refresh token throws InvalidTokenError', async () => {

                const err = await rejection(definition.refreshAccessToken(mockContext({ refreshToken: undefined })));
                assert.ok(err instanceof InvalidTokenError);
                assert.match(err.message, /no refresh token/);
            });

            it('refreshAccessToken: other refusals and temporary failures do not invalidate the account', async () => {

                for (const [label, token] of [
                    ['invalid_client', () => ({ error: 'invalid_client' })],
                    ['invalid_client_secret', () => ({ error: 'invalid_client_secret' })],
                    ['rate limit', fail(httpError(400, { error: 'Access Denied', status: 'failure' }))],
                    ['5xx', fail(httpError(503, 'Service Unavailable'))],
                    ['timeout', fail(new Error('timeout of 10000ms exceeded'))]
                ]) {
                    const err = await rejection(definition.refreshAccessToken(mockContext({ token })));
                    assert.strictEqual(isRejectedToken(err), false, label);
                }
            });

            it('refreshAccessToken without a known data center: rejected only when all of them reject it', async () => {

                // The Auth Hub refreshes without profileInfo.
                const all = await rejection(definition.refreshAccessToken(
                    mockContext({ profileInfo: undefined, token: () => ({ error: 'invalid_code' }) })
                ));
                assert.ok(all instanceof InvalidTokenError);

                for (const answer of [
                    () => ({ error: 'invalid_client' }),
                    fail(new Error('timeout of 10000ms exceeded'))
                ]) {
                    const token = origin => (
                        origin === 'https://accounts.zoho.eu' ? answer() : { error: 'invalid_code' }
                    );
                    const err = await rejection(definition.refreshAccessToken(
                        mockContext({ profileInfo: undefined, token })
                    ));
                    assert.strictEqual(isRejectedToken(err), false);
                }
            });
        });
    }
});
