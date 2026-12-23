const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../test/utils.js');

describe('quickbooks auth.js', function() {

    let context;
    let definition;

    /** An axios-like error of the HTTP client, with the request config holding the token. */
    const httpError = (status, data) => {
        const err = new Error('Request failed with status code ' + status);
        err.response = { status, data };
        err.config = { headers: { Authorization: 'Bearer secret-token' } };
        return err;
    };

    /** The engine's rule (Service.isInvalidTokenError): 400/401/403 or InvalidTokenError. */
    const isRejectedToken = err => [400, 401, 403].includes(err?.statusCode || err?.response?.status)
        || err?.name === 'InvalidTokenError';

    beforeEach(function() {
        context = {
            ...testUtils.createMockContext(),
            accessToken: 'secret-token',
            config: {}
        };
        definition = require('../../auth').definition();
    });

    afterEach(function() {
        sinon.restore();
    });

    describe('validateAccessToken', function() {

        it('calls the userinfo endpoint with the access token', async function() {

            context.httpRequest = sinon.stub().resolves({ data: { email: 'a@b.c' } });
            const data = await definition.validateAccessToken(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.equal(options.url, 'https://accounts.platform.intuit.com/v1/openid_connect/userinfo');
            assert.equal(options.method, 'GET');
            assert.equal(options.headers.Authorization, 'Bearer secret-token');
            assert.equal(data.email, 'a@b.c');
        });

        it('throws an Error with statusCode 401 that the engine sees as a rejected token', async function() {

            context.httpRequest = sinon.stub().rejects(httpError(401, { error: 'invalid_token' }));

            await assert.rejects(definition.validateAccessToken(context), err => {
                assert.ok(err instanceof Error);
                assert.equal(err.statusCode, 401);
                assert.ok(isRejectedToken(err));
                assert.match(err.message, /HTTP 401 to validate the access token: invalid_token/);
                assert.ok(!JSON.stringify(err).includes('secret-token'));
                assert.ok(!err.message.includes('secret-token'));
                return true;
            });
        });

        it('keeps 403 as a rejected token', async function() {

            context.httpRequest = sinon.stub().rejects(httpError(403, ''));

            await assert.rejects(definition.validateAccessToken(context), err => {
                assert.equal(err.statusCode, 403);
                assert.ok(isRejectedToken(err));
                return true;
            });
        });

        it('throws a 503 that the engine does not see as a rejected token', async function() {

            context.httpRequest = sinon.stub().rejects(httpError(503, '<html>Service Unavailable</html>'));

            await assert.rejects(definition.validateAccessToken(context), err => {
                assert.equal(err.statusCode, 503);
                assert.ok(!isRejectedToken(err));
                assert.match(err.message, /HTTP 503 to validate the access token\.$/);
                return true;
            });
        });

        it('throws a network failure without a status', async function() {

            const err = new Error('connect ECONNRESET');
            err.code = 'ECONNRESET';
            context.httpRequest = sinon.stub().rejects(err);

            await assert.rejects(definition.validateAccessToken(context), err => {
                assert.equal(err.statusCode, undefined);
                assert.ok(!isRejectedToken(err));
                assert.match(err.message, /ECONNRESET/);
                return true;
            });
        });
    });

    describe('requestProfileInfo', function() {

        it('returns the userinfo with the realm ID of the redirection', async function() {

            await definition.processRedirectionCallback({ realmId: '1234567890' });
            context.httpRequest = sinon.stub().resolves({ data: { email: 'a@b.c' } });
            const data = await definition.requestProfileInfo(context);

            assert.deepEqual(data, { email: 'a@b.c', companyId: '1234567890' });
        });

        it('uses the sandbox accounts URL when configured', async function() {

            context.config = { sandbox: 'true' };
            context.httpRequest = sinon.stub().resolves({ data: {} });
            await definition.requestProfileInfo(context);

            assert.equal(
                context.httpRequest.firstCall.args[0].url,
                'https://sandbox-accounts.platform.intuit.com/v1/openid_connect/userinfo'
            );
        });

        it('keeps the status of a rejected token', async function() {

            context.httpRequest = sinon.stub().rejects(httpError(401, { error: 'invalid_token' }));

            await assert.rejects(definition.requestProfileInfo(context), err => err.statusCode === 401);
        });
    });
});
