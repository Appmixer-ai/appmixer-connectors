'use strict';

const assert = require('assert');
const sinon = require('sinon');

describe('linear auth.js', function() {

    let context;
    const { definition } = require('../../auth');

    class InvalidTokenError extends Error {
        constructor(message) {
            super(message);
            this.name = 'InvalidTokenError';
        }
    }

    /** An axios-like error of the HTTP client. */
    const httpError = (status, data) => {
        const err = new Error('Request failed with status code ' + status);
        err.response = { status, data };
        return err;
    };

    /** The engine's rule (Service.isInvalidTokenError): 400/401/403 or InvalidTokenError. */
    const isRejectedToken = err => [400, 401, 403].includes(err?.statusCode || err?.response?.status)
        || err?.name === 'InvalidTokenError';

    beforeEach(function() {
        context = {
            accessToken: 'secret-token',
            httpRequest: sinon.stub(),
            InvalidTokenError
        };
    });

    afterEach(function() {
        sinon.restore();
    });

    describe('validateAccessToken', function() {

        it('queries the viewer with the access token and resolves on a viewer', async function() {

            context.httpRequest.resolves({ data: { data: { viewer: { id: 'u1' } } } });
            const result = await definition.validateAccessToken(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.equal(options.method, 'POST');
            assert.equal(options.url, 'https://api.linear.app/graphql');
            assert.equal(options.headers.Authorization, 'Bearer secret-token');
            assert.deepEqual(result, { id: 'u1' });
        });

        it('throws a 401 that the engine sees as a rejected token', async function() {

            const original = httpError(401, { errors: [{ message: 'Authentication required, not authenticated' }] });
            context.httpRequest.rejects(original);

            await assert.rejects(definition.validateAccessToken(context), err => {
                assert.strictEqual(err, original);
                assert.ok(isRejectedToken(err));
                return true;
            });
        });

        it('throws a 503 that the engine does not see as a rejected token', async function() {

            context.httpRequest.rejects(httpError(503, 'Service Unavailable'));

            await assert.rejects(definition.validateAccessToken(context), err => {
                assert.equal(err.response.status, 503);
                assert.ok(!isRejectedToken(err));
                return true;
            });
        });

        it('throws InvalidTokenError on a 200 with an authentication error in errors', async function() {

            context.httpRequest.resolves({
                data: {
                    data: null,
                    errors: [{
                        message: 'Authentication required, not authenticated',
                        extensions: { type: 'authentication error', code: 'AUTHENTICATION_ERROR' }
                    }]
                }
            });

            await assert.rejects(definition.validateAccessToken(context), err => {
                assert.ok(err instanceof InvalidTokenError);
                assert.ok(isRejectedToken(err));
                assert.match(err.message, /Authentication required/);
                assert.ok(!err.message.includes('secret-token'));
                return true;
            });
        });

        it('throws a plain Error on a 200 without a viewer and without an authentication error', async function() {

            context.httpRequest.resolves({
                data: { data: null, errors: [{ message: 'Internal server error', extensions: { code: 'INTERNAL_ERROR' } }] }
            });

            await assert.rejects(definition.validateAccessToken(context), err => {
                assert.ok(!(err instanceof InvalidTokenError));
                assert.ok(!isRejectedToken(err));
                assert.match(err.message, /Internal server error/);
                return true;
            });
        });

        it('throws a plain Error on an empty 200', async function() {

            context.httpRequest.resolves({ data: {} });

            await assert.rejects(definition.validateAccessToken(context), err => {
                assert.ok(!isRejectedToken(err));
                assert.match(err.message, /no viewer/);
                return true;
            });
        });
    });
});
