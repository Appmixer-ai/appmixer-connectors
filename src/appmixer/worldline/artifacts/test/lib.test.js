'use strict';

const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../test/utils.js');
const lib = require('../../lib');

const AUTH = {
    environment: 'test',
    merchantId: 'TESTPSPID',
    apiKeyId: 'EC36A74A98D21',
    apiSecret: '6Kj5HT0MQKC6D8eb7W3lTg71kVKVDSt1'
};

function createContext() {

    const context = testUtils.createMockContext({ auth: { ...AUTH }, log: sinon.stub() });
    context.httpRequest = sinon.stub().resolves({ status: 200, data: { ok: true }, headers: {} });
    return context;
}

describe('worldline lib', function() {

    // Test vectors of the official SDK:
    // https://github.com/wl-online-payments-direct/sdk-nodejs/blob/main/__tests__/unit/authentication/v1hmac.test.ts
    describe('createSignature (SDK test vectors)', function() {

        it('GET request without X-GCS headers', function() {

            const signature = lib.createSignature({
                method: 'GET',
                contentType: '',
                date: 'Fri, 06 Jun 2014 13:39:43 GMT',
                headers: {},
                path: '/v2/9991/tokens/123456789',
                secret: '6Kj5HT0MQKC6D8eb7W3lTg71kVKVDSt1'
            });
            assert.strictEqual(signature, 'Y3E5YaU3oQCt4osEotLGb9W0cMclIzlCpvbaD1KhWxE=');
        });

        it('DELETE request with X-GCS headers (content type not signed for DELETE)', function() {

            const signature = lib.createSignature({
                method: 'DELETE',
                contentType: 'application/json',
                date: 'Fri, 06 Jun 2014 13:39:43 GMT',
                headers: {
                    'x-gcs-clientmetainfo': 'processed header value',
                    'x-gcs-customerheader': 'processed header value',
                    'x-gcs-servermetainfo': 'processed header value'
                },
                path: '/v2/9991/tokens/123456789',
                secret: 'secretApiKey'
            });
            assert.strictEqual(signature, 'ZwEzZQwZxSOSSlUcXqcLWllnw2REyh8abdJBsVWsQ1k=');
        });

        it('authorization header, minimal example (non X-GCS headers are ignored)', function() {

            const header = lib.authorizationHeader({
                apiKeyId: '5e45c937b9db33ae',
                secret: 'I42Zf4pVnRdroHfuHnRiJjJ2B6+22h0yQt/R3nZR8Xg=',
                method: 'GET',
                contentType: '',
                date: 'Fri, 06 Jun 2014 13:39:43 GMT',
                headers: { 'User-Agent': 'Apache-HttpClient/4.3.4 (java 1.5)', Date: 'Fri, 06 Jun 2014 13:39:43 GMT' },
                path: '/v2/1/tokens/123456789'
            });
            assert.strictEqual(header, 'GCS v1HMAC:5e45c937b9db33ae:UpOoo/pmmj7tW03IbEcw2WtJURFCKL2/J6hqMc+1h1I=');
        });

        it('authorization header, full example (mixed-case X-GCS headers sorted)', function() {

            const header = lib.authorizationHeader({
                apiKeyId: '5e45c937b9db33ae',
                secret: 'I42Zf4pVnRdroHfuHnRiJjJ2B6+22h0yQt/R3nZR8Xg=',
                method: 'DELETE',
                contentType: 'application/json',
                date: 'Fri, 06 Jun 2014 13:39:43 GMT',
                headers: {
                    'User-Agent': 'Apache-HttpClient/4.3.4 (java 1.5)',
                    'X-GCS-ServerMetaInfo': 'processed header value',
                    'X-GCS-ClientMetaInfo': 'processed header value',
                    'Content-Type': 'application/json',
                    'X-GCS-CustomerHeader': 'processed header value',
                    Date: 'Fri, 06 Jun 2014 13:39:43 GMT'
                },
                path: '/v2/1/tokens/123456789'
            });
            assert.strictEqual(header, 'GCS v1HMAC:5e45c937b9db33ae:grbqq87sHbkoDBhUKzhDOZV343XWHXHxUX7akPiXkVM=');
        });

        it('canonicalizes header values like the SDK', function() {

            assert.strictEqual(lib.canonicalHeaderValue('aap\nnoot  '), 'aap noot');
            assert.strictEqual(lib.canonicalHeaderValue(' aap\r\n  noot'), 'aap noot');
            assert.strictEqual(
                lib.canonicalHeaderValue(' some value  \r\n \n with  some \r\n  spaces '),
                'some value    with  some  spaces'
            );
            assert.strictEqual(lib.canonicalHeaderValue('   '), '');
        });
    });

    describe('request', function() {

        it('POST: exact application/json content type, JSON string body, signed path and idempotence key', async function() {

            const context = createContext();
            await lib.apiRequest(context, {
                method: 'POST',
                path: '/payments/123_0/capture',
                data: { amount: 1000 },
                idempotent: true
            });

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, 'https://payment.direct.ecom.preprod.worldline-solutions.com/v2/TESTPSPID/payments/123_0/capture');
            assert.strictEqual(options.headers['Content-Type'], 'application/json');
            assert.strictEqual(options.data, '{"amount":1000}');
            assert.ok(options.headers['X-GCS-Idempotence-Key']);

            const expected = lib.authorizationHeader({
                apiKeyId: AUTH.apiKeyId,
                secret: AUTH.apiSecret,
                method: 'POST',
                contentType: 'application/json',
                date: options.headers.Date,
                headers: { 'X-GCS-Idempotence-Key': options.headers['X-GCS-Idempotence-Key'] },
                path: '/v2/TESTPSPID/payments/123_0/capture'
            });
            assert.strictEqual(options.headers.Authorization, expected);
        });

        it('idempotence key: the same message keeps its key on a retry, another message gets another key', async function() {

            const keyFor = async (messageId, amount = 1000) => {
                const context = createContext();
                context.componentId = 'comp-1';
                context.messages = { in: { content: {}, correlationId: 'run-1', messageId } };
                await lib.apiRequest(context, { method: 'POST', path: '/payments/123_0/capture', data: { amount }, idempotent: true });
                return context.httpRequest.firstCall.args[0].headers['X-GCS-Idempotence-Key'];
            };
            const first = await keyFor('msg-1');
            assert.strictEqual(await keyFor('msg-1'), first, 'a retry of the same message sends the same key');
            assert.notStrictEqual(await keyFor('msg-2'), first, 'another message (e.g. another Each item) gets another key');
            assert.notStrictEqual(await keyFor('msg-1', 500), first, 'another body gets another key');
            assert.ok(first.length <= 40 && /^[0-9a-f]+$/.test(first), 'at most 40 ASCII characters');
        });

        it('a 409 on an idempotent request (still in progress) is retryable, not a CancelError', async function() {

            const context = createContext();
            const error = new Error('Request failed');
            error.response = { status: 409, data: { errorId: 'e1', errors: [{ id: 'IDEMPOTENCE_IN_PROGRESS', message: 'in progress' }] } };
            context.httpRequest.rejects(error);
            await assert.rejects(
                () => lib.apiRequest(context, { method: 'POST', path: '/payments/1_0/refund', data: {}, idempotent: true }),
                err => err.name !== 'CancelError' && err.status === 409
            );
        });

        it('GET: no content type, query string is part of the signed path', async function() {

            const context = createContext();
            await lib.apiRequest(context, { method: 'GET', path: '/services/testconnection', params: { a: 'b c' } });

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.headers['Content-Type'], undefined);
            assert.strictEqual(options.data, undefined);
            assert.ok(options.url.endsWith('/v2/TESTPSPID/services/testconnection?a=b+c'));
            const signature = options.headers.Authorization.split(':')[2];
            assert.strictEqual(signature, lib.createSignature({
                method: 'GET',
                date: options.headers.Date,
                path: '/v2/TESTPSPID/services/testconnection?a=b+c',
                secret: AUTH.apiSecret
            }));
        });

        it('makes no request for an unknown environment or an invalid PSPID', async function() {

            for (const auth of [{ ...AUTH, environment: 'evil.example/x?' }, { ...AUTH, merchantId: 'evil.example/x?' }]) {
                const context = createContext();
                context.auth = auth;
                await assert.rejects(() => lib.apiRequest(context, { method: 'GET', path: '/services/testconnection' }));
                assert.strictEqual(context.httpRequest.callCount, 0);
            }
        });

        it('turns an API error into a readable CancelError without the request headers', async function() {

            const context = createContext();
            const error = new Error('Request failed');
            error.response = { status: 409, data: { errorId: 'e1', errors: [{ id: 'INVALID_STATE', message: 'not active' }] } };
            context.httpRequest.rejects(error);
            await assert.rejects(
                () => lib.apiRequest(context, { method: 'POST', path: '/paymentlinks/1/cancel' }),
                err => err.name === 'CancelError' && err.status === 409 && /INVALID_STATE not active/.test(err.message)
            );
        });

        it('names the invalid field of a request validation error', async function() {

            const context = createContext();
            const error = new Error('Request failed');
            error.response = {
                status: 400,
                data: {
                    type: '/validation-error',
                    title: 'Your request parameters didn\'t validate.',
                    detail: 'Some errors occured during the validation of your request.',
                    status: 400,
                    errors: [{
                        type: '/invalid-parameters',
                        title: 'Invalid Parameter',
                        detail: 'The field Locale must match the regular expression \'^[a-z]{2}-[A-Z]{2}$\'.',
                        instance: '/locale'
                    }]
                }
            };
            context.httpRequest.rejects(error);
            await assert.rejects(
                () => lib.apiRequest(context, { method: 'POST', path: '/paymentlinks/1/share' }),
                err => err.status === 400 && /The field Locale must match .* \(\/locale\)/.test(err.message)
            );
        });
    });
});
