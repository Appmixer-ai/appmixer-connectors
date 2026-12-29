'use strict';

const assert = require('assert');
const sinon = require('sinon');

const auth = require('../../auth');

// The engine treats an error from validateAccessToken as a rejected token when its
// statusCode (or axios response.status) is 400/401/403, or it is an InvalidTokenError.
// Any other error is a temporary failure. It ignores the return value.
const isRejectedToken = (err, context) => {
    if (context.InvalidTokenError && err instanceof context.InvalidTokenError) return true;
    const status = err.statusCode || err.response?.status;
    return [400, 401, 403].includes(status);
};

const httpError = (status) => {
    const err = new Error(`Request failed with status code ${status}`);
    err.response = { status, data: { errors: [{ category: 'AUTHENTICATION_ERROR' }] } };
    return err;
};

describe('Square -> auth validateAccessToken', () => {

    let context;

    beforeEach(() => {
        class InvalidTokenError extends Error {}
        context = {
            accessToken: 'token',
            config: {},
            InvalidTokenError,
            httpRequest: sinon.stub()
        };
    });

    it('throws a rejected-token error when Square answers 401', async () => {

        context.httpRequest.rejects(httpError(401));

        await assert.rejects(
            auth.definition.validateAccessToken(context),
            err => isRejectedToken(err, context)
        );
    });

    it('throws a non-rejected error when Square answers 503', async () => {

        context.httpRequest.rejects(httpError(503));

        await assert.rejects(
            auth.definition.validateAccessToken(context),
            err => !isRejectedToken(err, context)
        );
    });

    it('returns the merchant profile for a valid token', async () => {

        context.httpRequest.resolves({ data: { merchant: { id: 'M1' } } });

        const result = await auth.definition.validateAccessToken(context);

        assert.deepStrictEqual(result, { merchant: { id: 'M1' } });
        assert.strictEqual(context.httpRequest.firstCall.args[0].url, 'https://connect.squareup.com/v2/merchants/me');
    });
});
