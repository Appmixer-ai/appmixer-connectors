'use strict';

const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../test/utils.js');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');

function createContext(content) {

    const context = testUtils.createMockContext({
        auth: { environment: 'production', merchantId: 'PSPID1', apiKeyId: 'key', apiSecret: 'secret' },
        log: sinon.stub(),
        messages: { in: { content } }
    });
    context.httpRequest = sinon.stub().resolves({ status: 200, data: { id: '1' }, headers: {} });
    return context;
}

describe('worldline MakeApiCall', function() {

    it('replaces {merchantId}, sends Designer key-value headers and parameters, drops reserved headers', async function() {

        const context = createContext({
            url: '/v2/{merchantId}/payments/1_0/details',
            method: 'GET',
            headers: '{"X-GCS-ServerMetaInfo":"meta","Authorization":"Bearer x","Accept":"application/json"}',
            parameters: '{"q":"1"}'
        });
        await MakeApiCall.receive(context);

        const options = context.httpRequest.firstCall.args[0];
        assert.strictEqual(options.url, 'https://payment.direct.ecom.worldline-solutions.com/v2/PSPID1/payments/1_0/details?q=1');
        assert.strictEqual(options.headers['X-GCS-ServerMetaInfo'], 'meta');
        assert.strictEqual(options.headers.Accept, 'application/json');
        assert.ok(options.headers.Authorization.startsWith('GCS v1HMAC:key:'));
        assert.deepStrictEqual(context.sendJson.firstCall.args, [{ statusCode: 200, headers: {}, body: { id: '1' } }, 'out']);
    });

    for (const url of [
        'https://evil.example/v2/PSPID1/payments',
        '//evil.example/v2/PSPID1/payments',
        'https://user:pass@payment.direct.ecom.worldline-solutions.com/v2/PSPID1',
        'https://payment.direct.ecom.preprod.worldline-solutions.com/v2/PSPID1/payments'
    ]) {
        it(`rejects ${url} without making a request`, async function() {

            const context = createContext({ url, method: 'GET' });
            await assert.rejects(() => MakeApiCall.receive(context), err => err.name === 'CancelError');
            assert.strictEqual(context.httpRequest.callCount, 0);
        });
    }

    it('rejects a body on GET', async function() {

        const context = createContext({ url: '/v2/PSPID1/services/testconnection', method: 'GET', body: '{"a":1}' });
        await assert.rejects(() => MakeApiCall.receive(context), err => err.name === 'CancelError');
        assert.strictEqual(context.httpRequest.callCount, 0);
    });
});
