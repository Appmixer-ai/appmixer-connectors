'use strict';

const assert = require('assert');
const path = require('path');
const sinon = require('sinon');

const ROOT = path.join(__dirname, '../..');
const MakeApiCall = require(path.join(ROOT, 'core', 'MakeApiCall', 'MakeApiCall.js'));

class CancelError extends Error {}

const createContext = (content) => ({
    auth: { apiKey: 'merk-test-key' },
    messages: { in: { content } },
    CancelError,
    httpRequest: sinon.stub().resolves({ status: 200, headers: {}, data: { ok: true } }),
    sendJson: sinon.stub().resolves()
});

describe('merk', function() {

    describe('MakeApiCall', function() {

        it('resolves a relative path against https://api.merk.cz and sends the key there', async function() {

            for (const url of ['/suggest/', 'suggest/']) {
                const context = createContext({ url, method: 'GET', parameters: '{"regno":"27082440"}' });
                await MakeApiCall.receive(context);

                const request = context.httpRequest.firstCall.args[0];
                assert.strictEqual(request.url, 'https://api.merk.cz/suggest/', url);
                assert.strictEqual(request.headers.Authorization, 'Token merk-test-key');
                assert.deepStrictEqual(request.params, { regno: '27082440' });
            }
        });

        it('accepts a full URL on https://api.merk.cz, also with the explicit :443 port', async function() {

            for (const url of ['https://api.merk.cz/vokativ/?name=Jan', 'https://api.merk.cz:443/vokativ/?name=Jan']) {
                const context = createContext({ url, method: 'GET' });
                await MakeApiCall.receive(context);
                assert.strictEqual(context.httpRequest.firstCall.args[0].url, 'https://api.merk.cz/vokativ/?name=Jan', url);
            }
        });

        it('never sends the key to another host, over http or with embedded credentials', async function() {

            for (const url of [
                'https://evil.example/suggest/',
                '//evil.example/suggest/',
                'http://api.merk.cz/suggest/',
                'https://api.merk.cz.evil.example/suggest/',
                'https://user:pass@api.merk.cz/suggest/',
                'https://api.merk.cz:8443/suggest/'
            ]) {
                const context = createContext({ url, method: 'GET' });
                await assert.rejects(MakeApiCall.receive(context), CancelError, url);
                assert(context.httpRequest.notCalled, url);
            }
        });
    });
});
