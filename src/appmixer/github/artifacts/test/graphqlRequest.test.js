'use strict';

const assert = require('assert');
const lib = require('../../lib');

class CancelError extends Error {}

const contextWith = (data) => ({
    auth: { accessToken: 'token' },
    CancelError,
    httpRequest: async () => ({ data, status: 200 })
});

describe('github lib.graphqlRequest', () => {

    it('returns the data object', async () => {
        const data = await lib.graphqlRequest(contextWith({ data: { viewer: { login: 'octocat' } } }), 'query { viewer { login } }');
        assert.deepStrictEqual(data, { viewer: { login: 'octocat' } });
    });

    it('cancels on an error of the query', async () => {
        const context = contextWith({ errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a node with the global id of \'x\'' }] });
        await assert.rejects(lib.graphqlRequest(context, 'query { node(id: "x") { id } }'), (err) => {
            assert.ok(err instanceof CancelError);
            assert.match(err.message, /Could not resolve/);
            return true;
        });
    });

    it('throws a retryable error when GitHub fails to execute the query', async () => {
        const message = 'Something went wrong while executing your query on 2026-12-03T08:11:39Z. Please include `E2D0:1B2B5A:2F6C5FE:478609B:6B11243A` when reporting this issue.';
        const context = contextWith({ data: null, errors: [{ message }] });
        await assert.rejects(lib.graphqlRequest(context, 'mutation { x }'), (err) => {
            assert.ok(!(err instanceof CancelError));
            assert.strictEqual(err.message, message);
            return true;
        });
    });
});
