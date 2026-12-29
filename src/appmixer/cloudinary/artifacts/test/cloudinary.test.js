'use strict';

const assert = require('assert');
const path = require('path');
const sinon = require('sinon');

const ROOT = path.join(__dirname, '../..');
const lib = require(path.join(ROOT, 'lib.js'));
const auth = require(path.join(ROOT, 'auth.js'));
const load = (name) => require(path.join(ROOT, 'core', name, name + '.js'));

class CancelError extends Error {}

const AUTH = { cloudName: 'demo', apiKey: '123456789012345', apiSecret: 'secret-abc', region: 'us' };

const createContext = (overrides = {}) => {

    let state = overrides.state;
    const sent = [];
    const context = {
        auth: { ...AUTH },
        config: {},
        properties: {},
        componentId: 'component-1',
        messages: { in: { content: {} } },
        CancelError,
        httpRequest: sinon.stub(),
        sendJson: sinon.stub().callsFake(async (data, port) => sent.push({ data, port })),
        response: sinon.stub().resolves(),
        getWebhookUrl: () => 'https://api.appmixer.example/flows/1/components/2',
        loadState: async () => state,
        saveState: async (value) => {
            state = value;
        },
        lock: async () => ({ unlock: async () => {} }),
        staticCache: (() => {
            const cache = new Map();
            return { get: async (key) => cache.get(key), set: async (key, value) => cache.set(key, value) };
        })(),
        log: async () => {},
        ...overrides
    };
    context.sent = sent;
    context.getState = () => state;
    return context;
};

describe('appmixer.cloudinary', function() {

    afterEach(() => sinon.restore());

    describe('account host and credentials', function() {

        it('builds the base URL from the region and the cloud name and sends Basic auth', async function() {

            const context = createContext();
            context.auth.region = 'eu';
            context.httpRequest.resolves({ data: { status: 'ok' } });

            await lib.apiRequest(context, { path: '/ping' });

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, 'https://api-eu.cloudinary.com/v1_1/demo/ping');
            const expected = 'Basic ' + Buffer.from('123456789012345:secret-abc').toString('base64');
            assert.strictEqual(options.headers.Authorization, expected);
        });

        it('defaults to the US data center when no region is stored', function() {

            assert.strictEqual(lib.apiBaseUrl({ cloudName: 'demo' }), 'https://api.cloudinary.com/v1_1/demo');
        });

        for (const cloudName of ['../other', 'demo/x', 'demo?x=1', 'evil.example', '', undefined]) {
            it('makes no request for the cloud name ' + JSON.stringify(cloudName), async function() {

                const context = createContext();
                context.auth.cloudName = cloudName;
                await assert.rejects(lib.apiRequest(context, { path: '/ping' }), /cloud name/);
                sinon.assert.notCalled(context.httpRequest);
            });
        }

        it('makes no request for a region outside the list', async function() {

            const context = createContext();
            context.auth.region = 'evil.example';
            await assert.rejects(lib.apiRequest(context, { path: '/ping' }), /region/);
            sinon.assert.notCalled(context.httpRequest);
        });

        it('auth.js validate rejects an invalid cloud name before any request', async function() {

            const context = { ...AUTH, cloudName: 'evil.example/x?', httpRequest: sinon.stub() };
            await assert.rejects(auth.definition.validate(context), /cloud name/);
            sinon.assert.notCalled(context.httpRequest);
        });

        it('auth.js names the account by cloud name and the end of the API key', async function() {

            const context = { ...AUTH, httpRequest: sinon.stub().resolves({ data: { cloud_name: 'demo' } }) };
            const profile = await auth.definition.requestProfileInfo(context);
            assert.strictEqual(profile.accountName, 'demo (API key …2345)');
            assert.strictEqual(context.httpRequest.firstCall.args[0].url, 'https://api.cloudinary.com/v1_1/demo/config');
        });
    });

    describe('errors', function() {

        it('turns a client error into a CancelError with the Cloudinary message', async function() {

            const context = createContext();
            const err = new Error('Request failed with status code 404');
            err.response = { status: 404, data: { error: { message: 'Resource not found - abc' } } };
            context.httpRequest.rejects(err);

            await assert.rejects(lib.apiRequest(context, { path: '/resources/abc' }),
                (e) => e instanceof CancelError && /404: Resource not found - abc/.test(e.message));
        });

        it('keeps the Admin API rate limit (420) retryable', async function() {

            const context = createContext();
            const err = new Error('Request failed with status code 420');
            err.response = { status: 420, data: { error: { message: 'Rate Limit Exceeded' } } };
            context.httpRequest.rejects(err);

            await assert.rejects(lib.apiRequest(context, { path: '/resources/abc' }),
                (e) => !(e instanceof CancelError) && /420/.test(e.message));
        });
    });

    describe('UploadAsset', function() {

        it('uploads from a URL with form fields and returns the asset', async function() {

            const context = createContext();
            context.messages.in.content = {
                fileUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg',
                resourceType: 'image',
                publicId: 'e2e/sample',
                tags: 'a,b'
            };
            context.httpRequest.resolves({ data: { asset_id: 'id1', public_id: 'e2e/sample', signature: 'x', api_key: 'k' } });

            await load('UploadAsset').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.method, 'POST');
            assert.strictEqual(options.url, 'https://api.cloudinary.com/v1_1/demo/image/upload');
            assert.strictEqual(options.headers['Content-Type'], 'application/x-www-form-urlencoded');
            const form = new URLSearchParams(options.data);
            assert.strictEqual(form.get('file'), 'https://res.cloudinary.com/demo/image/upload/sample.jpg');
            assert.strictEqual(form.get('public_id'), 'e2e/sample');
            assert.strictEqual(form.get('tags'), 'a,b');
            assert.strictEqual(form.has('asset_folder'), false);
            assert.deepStrictEqual(context.sent[0], { port: 'out', data: { asset_id: 'id1', public_id: 'e2e/sample' } });
        });

        it('sends a file as a base64 data URI', async function() {

            const context = createContext({
                getFileInfo: async () => ({ filename: 'a.png', contentType: 'image/png', length: 3 }),
                loadFile: async () => Buffer.from('abc')
            });
            context.messages.in.content = { fileId: 'f1' };
            context.httpRequest.resolves({ data: { asset_id: 'id1' } });

            await load('UploadAsset').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, 'https://api.cloudinary.com/v1_1/demo/auto/upload');
            assert.strictEqual(new URLSearchParams(options.data).get('file'), 'data:image/png;base64,YWJj');
        });

        it('refuses a file too large for a data URI without a request', async function() {

            const context = createContext({
                getFileInfo: async () => ({ filename: 'big.mp4', length: 50 * 1024 * 1024 }),
                loadFile: sinon.stub()
            });
            context.messages.in.content = { fileId: 'f1' };

            await assert.rejects(load('UploadAsset').receive(context), /larger than 45 MB/);
            sinon.assert.notCalled(context.httpRequest);
            sinon.assert.notCalled(context.loadFile);
        });

        it('requires a file or a URL', async function() {

            const context = createContext();
            await assert.rejects(load('UploadAsset').receive(context), /File or File URL is required/);
        });
    });

    describe('FindAssets', function() {

        it('searches with the filters joined by AND, one page of 500, newest first', async function() {

            const context = createContext();
            context.messages.in.content = { expression: 'format:png', resourceType: 'image', tag: 'sale', outputType: 'array' };
            context.httpRequest.resolves({ data: { resources: [{ asset_id: 'a1', public_id: 'p1', status: 'active' }] } });

            await load('FindAssets').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.method, 'POST');
            assert.strictEqual(options.url, 'https://api.cloudinary.com/v1_1/demo/resources/search');
            assert.deepStrictEqual(options.data, {
                max_results: 500,
                sort_by: [{ created_at: 'desc' }],
                with_field: ['tags'],
                expression: '(format:png) AND (resource_type="image") AND (tags="sale")'
            });
            assert.deepStrictEqual(context.sent[0], { port: 'out', data: { result: [{ asset_id: 'a1', public_id: 'p1' }], count: 1 } });
        });

        it('escapes quotes in filter values', function() {

            assert.strictEqual(lib.assetExpression({ assetFolder: 'a"b' }), 'asset_folder="a\\"b"');
        });

        it('sends notFound for no match', async function() {

            const context = createContext();
            context.messages.in.content = { outputType: 'first' };
            context.httpRequest.resolves({ data: { resources: [] } });

            await load('FindAssets').receive(context);
            assert.deepStrictEqual(context.sent[0], { port: 'notFound', data: {} });
        });
    });

    describe('UpdateAsset and DeleteAsset', function() {

        it('updates only the fields that were filled in', async function() {

            const context = createContext();
            context.messages.in.content = { assetId: 'a1', displayName: 'New name', tags: 'x' };
            context.httpRequest.resolves({ data: {} });

            await load('UpdateAsset').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.method, 'PUT');
            assert.strictEqual(options.url, 'https://api.cloudinary.com/v1_1/demo/resources/a1');
            assert.strictEqual(options.data, 'display_name=New+name&tags=x');
            assert.deepStrictEqual(context.sent[0], { port: 'out', data: {} });
        });

        it('deletes by asset ID', async function() {

            const context = createContext();
            context.messages.in.content = { assetId: 'a1' };
            context.httpRequest.resolves({ data: { deleted: { a1: 'deleted' }, partial: false } });

            await load('DeleteAsset').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.method, 'DELETE');
            assert.strictEqual(options.url, 'https://api.cloudinary.com/v1_1/demo/resources?asset_ids%5B%5D=a1');
            assert.deepStrictEqual(context.sent[0], { port: 'out', data: {} });
        });

        it('reports an asset Cloudinary did not find', async function() {

            const context = createContext();
            context.messages.in.content = { assetId: 'a1' };
            context.httpRequest.resolves({ data: { deleted: { a1: 'not_found' }, partial: false } });

            await assert.rejects(load('DeleteAsset').receive(context), (e) => e instanceof CancelError && /not found/.test(e.message));
        });
    });

    describe('folders', function() {

        it('creates a folder with each path segment encoded', async function() {

            const context = createContext();
            context.messages.in.content = { folderPath: '/products/summer sale/' };
            context.httpRequest.resolves({ data: { success: true, path: 'products/summer sale', name: 'summer sale' } });

            await load('CreateFolder').receive(context);

            assert.strictEqual(context.httpRequest.firstCall.args[0].url, 'https://api.cloudinary.com/v1_1/demo/folders/products/summer%20sale');
            assert.deepStrictEqual(context.sent[0].data, { success: true, path: 'products/summer sale', name: 'summer sale' });
        });

        it('finds folders by name and path', async function() {

            const context = createContext();
            context.messages.in.content = { name: 'summer', path: 'products/summer', outputType: 'first' };
            context.httpRequest.resolves({ data: { folders: [{ name: 'summer', path: 'products/summer', external_id: 'f1' }] } });

            await load('FindFolders').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.url, 'https://api.cloudinary.com/v1_1/demo/folders/search');
            assert.deepStrictEqual(options.params, { max_results: 500, expression: '(name:"summer") AND (path="products/summer")' });
            assert.strictEqual(context.sent[0].data.external_id, 'f1');
        });
    });

    describe('MakeApiCall', function() {

        it('resolves a relative path against the account base URL', function() {

            const context = createContext();
            assert.strictEqual(lib.resolveApiUrl(context, '/resources/image'), 'https://api.cloudinary.com/v1_1/demo/resources/image');
            assert.strictEqual(lib.resolveApiUrl(context, 'ping'), 'https://api.cloudinary.com/v1_1/demo/ping');
            assert.strictEqual(lib.resolveApiUrl(context, 'https://api.cloudinary.com/v1_1/demo/usage'), 'https://api.cloudinary.com/v1_1/demo/usage');
        });

        for (const url of ['https://evil.example/x', '//evil.example/x', 'https://user:pw@api.cloudinary.com/v1_1/demo/ping', 'https://api-eu.cloudinary.com/v1_1/demo/ping']) {
            it('refuses ' + url, function() {

                assert.throws(() => lib.resolveApiUrl(createContext(), url), CancelError);
            });
        }

        it('passes the key-value inputs the Designer stores as JSON strings', async function() {

            const context = createContext();
            context.messages.in.content = { url: '/resources/image', method: 'GET', parameters: '{"max_results":"5"}', headers: '{"X-Test":"1"}' };
            context.httpRequest.resolves({ status: 200, headers: {}, data: { resources: [] } });

            await load('MakeApiCall').receive(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.deepStrictEqual(options.params, { max_results: '5' });
            assert.strictEqual(options.headers['X-Test'], '1');
            assert.ok(options.headers.Authorization.startsWith('Basic '));
        });
    });

    describe('webhook triggers', function() {

        const uploadPayload = {
            notification_type: 'upload',
            asset_id: 'a1',
            public_id: 'products/shoe',
            version: 1,
            resource_type: 'image',
            type: 'upload',
            asset_folder: 'products',
            api_key: '123',
            signature_key: '123'
        };

        const webhookContext = (state, query, data, properties = {}) => createContext({
            state,
            properties,
            messages: { webhook: { content: { query, data, headers: {} } } }
        });

        it('registers a trigger with a secret token in the webhook URL and deletes it on stop', async function() {

            const context = createContext();
            context.httpRequest.onFirstCall().resolves({ data: { id: 't1' } });
            context.httpRequest.onSecondCall().resolves({ data: { message: 'ok' } });
            const trigger = load('NewAssetUploaded');

            await trigger.start(context);
            const options = context.httpRequest.firstCall.args[0];
            const state = context.getState();
            assert.strictEqual(options.url, 'https://api.cloudinary.com/v1_1/demo/triggers');
            assert.strictEqual(options.data.event_type, 'upload');
            assert.strictEqual(options.data.uri, 'https://api.appmixer.example/flows/1/components/2?appmixerToken=' + state.token);
            assert.strictEqual(state.triggerId, 't1');
            assert.strictEqual(state.token.length, 64);

            await trigger.stop(context);
            const del = context.httpRequest.secondCall.args[0];
            assert.strictEqual(del.method, 'DELETE');
            assert.strictEqual(del.url, 'https://api.cloudinary.com/v1_1/demo/triggers/t1');
        });

        it('rejects a call without the token and emits nothing', async function() {

            for (const query of [{}, { appmixerToken: 'wrong' }]) {
                const context = webhookContext({ triggerId: 't1', token: 'secret-token' }, query, uploadPayload);
                await load('NewAssetUploaded').receive(context);
                sinon.assert.calledWith(context.response, { error: 'Forbidden' }, 403);
                assert.strictEqual(context.sent.length, 0);
            }
        });

        it('fails closed when the state has no token', async function() {

            const context = webhookContext({}, { appmixerToken: 'x' }, uploadPayload);
            await load('NewAssetUploaded').receive(context);
            sinon.assert.calledWith(context.response, { error: 'Forbidden' }, 403);
            assert.strictEqual(context.sent.length, 0);
        });

        it('emits an uploaded asset once, without the signing fields', async function() {

            const trigger = load('NewAssetUploaded');
            const state = { triggerId: 't1', token: 'secret-token' };
            const context = webhookContext(state, { appmixerToken: 'secret-token' }, uploadPayload);
            await trigger.receive(context);
            await trigger.receive(context);

            assert.strictEqual(context.sent.length, 1);
            assert.deepStrictEqual(context.sent[0].data, {
                asset_id: 'a1', public_id: 'products/shoe', version: 1, resource_type: 'image', type: 'upload', asset_folder: 'products'
            });
        });

        it('applies the Resource Type and Folder properties', async function() {

            const state = { token: 'secret-token' };
            const ok = { appmixerToken: 'secret-token' };
            const cases = [
                [{ resourceType: 'video' }, 0],
                [{ folder: 'other' }, 0],
                [{ folder: 'products', resourceType: 'image' }, 1]
            ];
            for (const [properties, expected] of cases) {
                const context = webhookContext(state, ok, uploadPayload, properties);
                await load('NewAssetUploaded').receive(context);
                assert.strictEqual(context.sent.length, expected, JSON.stringify(properties));
            }
            // Fixed folder mode: no asset_folder, the folder is the public ID path.
            const fixed = { ...uploadPayload, asset_folder: undefined };
            const context = webhookContext(state, ok, fixed, { folder: 'products' });
            await load('NewAssetUploaded').receive(context);
            assert.strictEqual(context.sent.length, 1);
        });

        it('emits one message per asset of a delete notification', async function() {

            const payload = {
                notification_type: 'delete',
                resources: [
                    { resource_type: 'image', type: 'upload', asset_id: 'd1', public_id: 'p1', version: 5, asset_folder: '' },
                    { resource_type: 'video', type: 'upload', asset_id: 'd2', public_id: 'p2', version: 6, asset_folder: '' }
                ],
                notification_context: { triggered_at: '2024-06-25T12:24:29.599817Z' }
            };
            const context = webhookContext({ token: 't' }, { appmixerToken: 't' }, payload, { resourceType: 'image' });
            await load('AssetDeleted').receive(context);

            assert.strictEqual(context.sent.length, 1);
            assert.deepStrictEqual(context.sent[0].data, {
                asset_id: 'd1', public_id: 'p1', display_name: undefined, asset_folder: '', resource_type: 'image',
                type: 'upload', version: 5, deleted_at: '2024-06-25T12:24:29.599817Z'
            });
        });

        it('ignores notifications of another event type', async function() {

            const context = webhookContext({ token: 't' }, { appmixerToken: 't' }, { ...uploadPayload, notification_type: 'rename' });
            await load('NewAssetUploaded').receive(context);
            assert.strictEqual(context.sent.length, 0);
            sinon.assert.calledWithExactly(context.response);
        });

        it('test() emits the newest matching asset read-only', async function() {

            const context = createContext({ properties: { resourceType: 'image', folder: 'products' } });
            context.httpRequest.resolves({ data: { resources: [{ asset_id: 'a9', public_id: 'products/x' }] } });
            const saveState = sinon.spy(context, 'saveState');

            await load('NewAssetUploaded').test(context);

            const options = context.httpRequest.firstCall.args[0];
            assert.strictEqual(options.data.max_results, 1);
            assert.strictEqual(options.data.expression, '(resource_type="image") AND (asset_folder="products")');
            assert.deepStrictEqual(context.sent[0].data, { asset_id: 'a9', public_id: 'products/x' });
            sinon.assert.notCalled(saveState);
        });
    });
});
