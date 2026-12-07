'use strict';

const assert = require('assert');
const sinon = require('sinon');
const plugin = require('../../plugin');

describe('google.drive plugin: picker', () => {

    let picker;

    beforeEach(async () => {
        const register = sinon.spy();
        await plugin({ pickers: { register } });
        assert(register.calledOnce);
        picker = register.firstCall.args[0];
    });

    afterEach(() => {
        sinon.restore();
    });

    it('registers nothing on a core without context.pickers', async () => {
        await plugin({});
    });

    describe('validateOptions', () => {

        it('defaults views to DOCS', () => {
            assert.deepStrictEqual(picker.validateOptions({}), { views: ['DOCS'], title: '' });
        });

        it('accepts known views and a title', () => {
            assert.deepStrictEqual(
                picker.validateOptions({ views: ['DOCS', 'FOLDERS'], title: 'Pick a file' }),
                { views: ['DOCS', 'FOLDERS'], title: 'Pick a file' }
            );
        });

        it('rejects unknown options', () => {
            assert.throws(() => picker.validateOptions({ views: ['DOCS'], developerKey: 'x' }), /developerKey/);
        });

        it('rejects unknown, empty or non-array views', () => {
            assert.throws(() => picker.validateOptions({ views: ['DOCS', 'NOPE'] }));
            assert.throws(() => picker.validateOptions({ views: [] }));
            assert.throws(() => picker.validateOptions({ views: 'DOCS' }));
        });

        it('rejects a non-string title', () => {
            assert.throws(() => picker.validateOptions({ title: { a: 1 } }));
        });
    });

    describe('renderPage', () => {

        const render = title => picker.renderPage({
            accessToken: 'token-1',
            options: { views: ['DOCS'], title },
            nonce: 'NONCE',
            resultUrl: 'https://api.example.com/pickers/result',
            resultSecret: 'a'.repeat(32)
        });

        it('puts the nonce on every script', () => {
            const scripts = render('Title').match(/<script[^>]*>/g);
            assert(scripts.length > 0);
            scripts.forEach(tag => assert(tag.includes('nonce="NONCE"'), tag));
        });

        it('keeps values from closing the script element', () => {
            const html = render('</script><script>alert(1)</script>');
            const scripts = html.match(/<script[^>]*>/g);
            assert.strictEqual(html.match(/<\/script>/gi).length, scripts.length);
            assert(html.includes('\\u003c/script>\\u003cscript>alert(1)\\u003c/script>'));
        });
    });

    describe('resolveItem', () => {

        it('reads the item from the Drive API', async () => {
            const fetch = sinon.stub(global, 'fetch').resolves({
                ok: true,
                json: async () => ({ id: 'file/1', name: 'Report', mimeType: 'application/pdf', extra: 'x' })
            });

            const item = await picker.resolveItem({ auth: { accessToken: 'token-1' }, itemId: 'file/1', options: {} });

            assert.deepStrictEqual(item, { id: 'file/1', name: 'Report', mimeType: 'application/pdf' });
            const [url, init] = fetch.firstCall.args;
            assert.strictEqual(url.pathname, '/drive/v3/files/file%2F1');
            assert.strictEqual(url.searchParams.get('supportsAllDrives'), 'true');
            assert.strictEqual(init.headers.Authorization, 'Bearer token-1');
        });

        it('fails when the Drive API refuses', async () => {
            sinon.stub(global, 'fetch').resolves({ ok: false, status: 404, text: async () => 'File not found' });

            await assert.rejects(
                picker.resolveItem({ auth: { accessToken: 'token-1' }, itemId: 'missing', options: {} }),
                /404/
            );
        });
    });
});
