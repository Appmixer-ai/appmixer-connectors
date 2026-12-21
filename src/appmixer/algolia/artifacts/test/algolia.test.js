'use strict';

const assert = require('assert');
const lib = require('../../lib');
const auth = require('../../auth');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const SaveRecord = require('../../core/SaveRecord/SaveRecord');
const GetRecord = require('../../core/GetRecord/GetRecord');
const PartialUpdateRecord = require('../../core/PartialUpdateRecord/PartialUpdateRecord');
const DeleteRecord = require('../../core/DeleteRecord/DeleteRecord');
const DeleteRecordsByQuery = require('../../core/DeleteRecordsByQuery/DeleteRecordsByQuery');
const FindRecords = require('../../core/FindRecords/FindRecords');
const FindIndices = require('../../core/FindIndices/FindIndices');
const ListIndices = require('../../core/ListIndices/ListIndices');
const BatchRecords = require('../../core/BatchRecords/BatchRecords');
const UpdateIndexSettings = require('../../core/UpdateIndexSettings/UpdateIndexSettings');

function httpError(status, data) {

    const error = new Error('Request failed with status code ' + status);
    error.response = { status, data };
    return error;
}

function createContext(options = {}) {

    const { handler = () => ({ data: {} }), content, properties = {}, timeout, authData, config = {} } = options;
    const context = {
        auth: authData || { applicationId: 'APP123', apiKey: 'secret-key' },
        properties,
        config: { taskInlineWaitMs: 50, ...config },
        messages: {},
        requests: [],
        sent: [],
        timeouts: [],
        CancelError: class CancelError extends Error {},
        staticCache: { get: async () => null, set: async () => {} },
        lock: async () => ({ unlock: async () => {} }),
        log: async () => {},
        httpRequest: async requestOptions => {
            context.requests.push(requestOptions);
            return handler(requestOptions, context);
        },
        sendJson: async (data, port) => {
            context.sent.push({ data, port });
        },
        setTimeout: async (payload, ms) => {
            context.timeouts.push({ payload, ms });
            return 'timeout-1';
        }
    };
    if (content) {
        context.messages.in = { content };
    }
    if (timeout) {
        context.messages.timeout = { content: timeout };
    }
    return context;
}

describe('algolia', () => {

    describe('Application ID in the request host', () => {

        it('rejects an Application ID that is not letters and digits', () => {

            for (const value of ['evil.example/x?', 'APP123.evil.com', 'APP 123', '', undefined, 'app-1']) {
                assert.throws(() => lib.apiOrigins(value), /Invalid Algolia Application ID/);
            }
        });

        it('makes no request when validating an account with an invalid Application ID', async () => {

            const context = createContext();
            context.applicationId = 'evil.example/x?';
            context.apiKey = 'k';
            await assert.rejects(() => auth.definition.validate(context), /Invalid Algolia Application ID/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('makes no request from a component when the stored Application ID is invalid', async () => {

            const context = createContext({
                authData: { applicationId: 'evil.example/x?', apiKey: 'k' },
                content: { indexName: 'products', objectID: '1' }
            });
            await assert.rejects(() => GetRecord.receive(context), /Invalid Algolia Application ID/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('validates with GET /1/indexes and both headers', async () => {

            const context = createContext({ handler: () => ({ data: { items: [] } }) });
            context.applicationId = 'APP123';
            context.apiKey = 'k';
            assert.strictEqual(await auth.definition.validate(context), true);
            assert.strictEqual(context.requests[0].url, 'https://APP123.algolia.net/1/indexes');
            assert.strictEqual(context.requests[0].headers['x-algolia-application-id'], 'APP123');
            assert.strictEqual(context.requests[0].headers['x-algolia-api-key'], 'k');
        });

        it('refuses a key without the listIndexes ACL (Search-Only API Key)', async () => {

            const context = createContext({ handler: () => { throw httpError(403, { message: 'Method not allowed with this API key', status: 403 }); } });
            context.applicationId = 'APP123';
            context.apiKey = 'search-only';
            await assert.rejects(() => auth.definition.validate(context), /listIndexes ACL/);
        });
    });

    describe('lib.apiRequest host fallback', () => {

        it('moves to the next host on a network error and on a 5xx', async () => {

            let calls = 0;
            const context = createContext({
                handler: () => {
                    calls++;
                    if (calls === 1) throw new Error('ECONNRESET');
                    if (calls === 2) throw httpError(503, { message: 'unavailable' });
                    return { data: { ok: true } };
                }
            });
            const { data } = await lib.apiRequest(context, { path: '/1/indexes' });
            assert.deepStrictEqual(data, { ok: true });
            assert.deepStrictEqual(context.requests.map(r => new URL(r.url).host), [
                'app123.algolia.net', 'app123-1.algolianet.com', 'app123-2.algolianet.com'
            ]);
        });

        it('does not retry a 4xx and reports the API message', async () => {

            const context = createContext({ handler: () => { throw httpError(404, { message: 'ObjectID does not exist', status: 404 }); } });
            await assert.rejects(() => lib.apiRequest(context, { path: '/1/indexes/products/x' }), /Algolia API error 404: ObjectID does not exist/);
            assert.strictEqual(context.requests.length, 1);
        });

        it('gives up after the four hosts', async () => {

            const context = createContext({ handler: () => { throw httpError(500, { message: 'boom' }); } });
            await assert.rejects(() => lib.apiRequest(context, { path: '/1/indexes' }), /Algolia API error 500: boom/);
            assert.strictEqual(context.requests.length, 4);
        });
    });

    describe('MakeApiCall', () => {

        it('pins the origin', () => {

            const context = createContext();
            assert.strictEqual(lib.resolveApiUrl(context, '/1/indexes'), 'https://app123.algolia.net/1/indexes');
            assert.strictEqual(lib.resolveApiUrl(context, '1/indexes?page=1'), 'https://app123.algolia.net/1/indexes?page=1');
            assert.strictEqual(lib.resolveApiUrl(context, 'https://APP123.algolia.net/1/keys'), 'https://app123.algolia.net/1/keys');
            assert.throws(() => lib.resolveApiUrl(context, 'https://evil.example/1/indexes'), /must target/);
            assert.throws(() => lib.resolveApiUrl(context, '//evil.example/1/indexes'), /must target/);
            assert.throws(() => lib.resolveApiUrl(context, 'https://u:p@APP123.algolia.net/1'), /credentials/);
        });

        it('sends the Designer key-value strings and keeps the auth headers', async () => {

            const context = createContext({
                handler: () => ({ status: 200, headers: { 'x-test': '1' }, data: { items: [] } }),
                content: {
                    url: '/1/indexes',
                    method: 'GET',
                    headers: '{"X-Custom":"yes","x-algolia-api-key":"other"}',
                    parameters: '{"hitsPerPage":"5"}'
                }
            });
            await MakeApiCall.receive(context);
            const request = context.requests[0];
            assert.strictEqual(request.url, 'https://APP123.algolia.net/1/indexes');
            assert.strictEqual(request.headers['X-Custom'], 'yes');
            assert.strictEqual(request.headers['x-algolia-api-key'], 'secret-key');
            assert.deepStrictEqual(request.params, { hitsPerPage: '5' });
            assert.deepStrictEqual(context.sent[0], { data: { statusCode: 200, headers: { 'x-test': '1' }, body: { items: [] } }, port: 'out' });
        });

        it('sends nothing for a foreign host', async () => {

            const context = createContext({ content: { url: 'https://evil.example/x', method: 'GET' } });
            await assert.rejects(() => MakeApiCall.receive(context), /must target/);
            assert.strictEqual(context.requests.length, 0);
        });
    });

    describe('waiting for write tasks', () => {

        it('sends the output of a write without polling when Wait for Indexing is off', async () => {

            const context = createContext({
                handler: () => ({ data: { taskID: 42, objectID: 'abc', createdAt: '2026-12-12T09:00:00Z' } }),
                content: { indexName: 'my index', record: '{"name":"Blue"}' }
            });
            await SaveRecord.receive(context);
            assert.strictEqual(context.requests.length, 1);
            assert.strictEqual(context.requests[0].method, 'POST');
            assert.strictEqual(context.requests[0].url, 'https://APP123.algolia.net/1/indexes/my%20index');
            assert.deepStrictEqual(context.requests[0].data, { name: 'Blue' });
            assert.deepStrictEqual(context.sent, [{
                data: { objectID: 'abc', taskID: 42, createdAt: '2026-12-12T09:00:00Z', indexName: 'my index' },
                port: 'out'
            }]);
        });

        it('polls the task until it is published, then sends', async () => {

            let polls = 0;
            const context = createContext({
                config: { taskInlineWaitMs: 5000 },
                handler: options => {
                    if (options.url.includes('/task/')) {
                        polls++;
                        return { data: { status: polls < 2 ? 'notPublished' : 'published' } };
                    }
                    return { data: { taskID: 42, objectID: 'abc' } };
                },
                content: { indexName: 'products', record: '{"name":"Blue"}', waitForIndexing: true }
            });
            await SaveRecord.receive(context);
            assert.strictEqual(polls, 2);
            assert.strictEqual(context.requests[1].url, 'https://APP123.algolia.net/1/indexes/products/task/42');
            assert.strictEqual(context.sent.length, 1);
            assert.strictEqual(context.timeouts.length, 0);
        });

        it('hands a task still pending after the inline wait to a continuation of at least a minute', async () => {

            const context = createContext({
                handler: options => (options.url.includes('/task/')
                    ? { data: { status: 'notPublished' } }
                    : { data: { taskID: 7 } }),
                content: { indexName: 'products', objectID: 'p1', waitForIndexing: true }
            });
            await DeleteRecord.receive(context);
            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.timeouts.length, 1);
            assert.ok(context.timeouts[0].ms >= 60000);
            assert.strictEqual(context.timeouts[0].payload.taskID, 7);
            assert.deepStrictEqual(context.timeouts[0].payload.output, {});
        });

        it('the continuation sends the stored output once published', async () => {

            const payload = {
                algoliaWaitForTask: true,
                indexName: 'products',
                taskID: 7,
                output: { taskID: 7, indexName: 'products' },
                port: 'out',
                deadline: Date.now() + 60000
            };
            const context = createContext({ handler: () => ({ data: { status: 'published' } }), timeout: payload });
            await UpdateIndexSettings.receive(context);
            assert.deepStrictEqual(context.sent, [{ data: { taskID: 7, indexName: 'products' }, port: 'out' }]);
            assert.strictEqual(context.requests.length, 1);
        });

        it('the continuation polls again before the deadline and fails after it', async () => {

            const base = { algoliaWaitForTask: true, indexName: 'products', taskID: 7, output: {}, port: 'out' };
            const pending = createContext({ handler: () => ({ data: { status: 'notPublished' } }), timeout: { ...base, deadline: Date.now() + 60000 } });
            await DeleteRecord.receive(pending);
            assert.strictEqual(pending.timeouts.length, 1);
            assert.strictEqual(pending.sent.length, 0);

            const late = createContext({ handler: () => ({ data: { status: 'notPublished' } }), timeout: { ...base, deadline: Date.now() - 1 } });
            await assert.rejects(() => DeleteRecord.receive(late), /did not publish task 7/);
        });
    });

    describe('components', () => {

        it('GetRecord returns objectID and the record', async () => {

            const context = createContext({
                handler: () => ({ data: { objectID: 'p1', name: 'Blue' } }),
                content: { indexName: 'products', objectID: 'p/1', attributesToRetrieve: 'name, price' }
            });
            await GetRecord.receive(context);
            assert.strictEqual(context.requests[0].url, 'https://APP123.algolia.net/1/indexes/products/p%2F1');
            assert.deepStrictEqual(context.requests[0].params, { attributesToRetrieve: 'name,price' });
            assert.deepStrictEqual(context.sent[0].data, { objectID: 'p1', record: { objectID: 'p1', name: 'Blue' } });
        });

        it('PartialUpdateRecord passes createIfNotExists', async () => {

            const context = createContext({
                handler: () => ({ data: { taskID: 1, objectID: 'p1', updatedAt: 'x' } }),
                content: { indexName: 'products', objectID: 'p1', attributes: { price: 1 }, createIfNotExists: false }
            });
            await PartialUpdateRecord.receive(context);
            assert.strictEqual(context.requests[0].url, 'https://APP123.algolia.net/1/indexes/products/p1/partial');
            assert.deepStrictEqual(context.requests[0].params, { createIfNotExists: 'false' });
            assert.deepStrictEqual(context.requests[0].data, { price: 1 });
        });

        it('rejects a record that is not a JSON object', async () => {

            const context = createContext({ content: { indexName: 'products', record: '[1,2]' } });
            await assert.rejects(() => SaveRecord.receive(context), /must be a JSON object/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('DeleteRecordsByQuery refuses empty filters', async () => {

            const context = createContext({ content: { indexName: 'products', filters: '  ' } });
            await assert.rejects(() => DeleteRecordsByQuery.receive(context), /Filters is required/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('DeleteRecordsByQuery sends the filters and returns an empty object', async () => {

            const context = createContext({
                handler: () => ({ data: { taskID: 3, updatedAt: 'x' } }),
                content: { indexName: 'products', filters: 'category:old' }
            });
            await DeleteRecordsByQuery.receive(context);
            assert.deepStrictEqual(context.requests[0].data, { filters: 'category:old' });
            assert.deepStrictEqual(context.sent, [{ data: {}, port: 'out' }]);
        });

        it('BatchRecords validates the operations', async () => {

            const bad = createContext({ content: { indexName: 'products', requests: '[{"action":"nope","body":{}}]' } });
            await assert.rejects(() => BatchRecords.receive(bad), /needs an action/);
            assert.strictEqual(bad.requests.length, 0);

            const good = createContext({
                handler: () => ({ data: { taskID: 9, objectIDs: ['a', 'b'] } }),
                content: { indexName: 'products', requests: '[{"action":"addObject","body":{"name":"A"}},{"action":"deleteObject","body":{"objectID":"b"}}]' }
            });
            await BatchRecords.receive(good);
            assert.strictEqual(good.requests[0].url, 'https://APP123.algolia.net/1/indexes/products/batch');
            assert.strictEqual(good.requests[0].data.requests.length, 2);
            assert.deepStrictEqual(good.sent[0].data, { taskID: 9, objectIDs: ['a', 'b'], indexName: 'products' });
        });

        it('FindRecords reads one page of 1000 and drops the search decorations', async () => {

            const context = createContext({
                handler: () => ({ data: { hits: [{ objectID: 'p1', name: 'Blue', _highlightResult: {}, _rankingInfo: {} }] } }),
                content: { indexName: 'products', query: 'blue', filters: 'price < 20', outputType: 'array' }
            });
            await FindRecords.receive(context);
            assert.strictEqual(context.requests[0].url, 'https://APP123.algolia.net/1/indexes/products/query');
            assert.strictEqual(context.requests[0].data.hitsPerPage, 1000);
            assert.strictEqual(context.requests[0].data.filters, 'price < 20');
            assert.deepStrictEqual(context.sent[0].data, {
                result: [{ objectID: 'p1', record: { objectID: 'p1', name: 'Blue' } }],
                count: 1
            });
        });

        it('FindRecords sends notFound for no hits and needs no request for output options', async () => {

            const empty = createContext({ handler: () => ({ data: { hits: [] } }), content: { indexName: 'products', outputType: 'first' } });
            await FindRecords.receive(empty);
            assert.deepStrictEqual(empty.sent, [{ data: {}, port: 'notFound' }]);

            const options = createContext({ content: { outputType: 'first' }, properties: { generateOutputPortOptions: true } });
            await FindRecords.receive(options);
            assert.strictEqual(options.requests.length, 0);
            assert.ok(options.sent[0].data.some(option => option.value === 'objectID'));
        });

        it('FindIndices filters the page by name', async () => {

            const context = createContext({
                handler: () => ({ data: { items: [{ name: 'products', entries: 1 }, { name: 'articles', entries: 2 }] } }),
                content: { nameContains: 'PROD', outputType: 'array' }
            });
            await FindIndices.receive(context);
            assert.deepStrictEqual(context.requests[0].params, { page: 0, hitsPerPage: 100 });
            assert.deepStrictEqual(context.sent[0].data, { result: [{ name: 'products', entries: 1 }], count: 1 });
        });

        it('ListIndices returns no options instead of an error in the inspector', async () => {

            const context = createContext({ handler: () => { throw httpError(403, { message: 'no' }); }, properties: { isSource: true } });
            await ListIndices.receive(context);
            assert.deepStrictEqual(context.sent, [{ data: { items: [] }, port: 'out' }]);
            assert.deepStrictEqual(ListIndices.toSelectArray({ items: [{ name: 'products' }] }), [{ label: 'products', value: 'products' }]);
        });

        it('UpdateIndexSettings forwards to replicas only when asked', async () => {

            const context = createContext({
                handler: () => ({ data: { taskID: 5, updatedAt: 'x' } }),
                content: { indexName: 'products', settings: '{"attributesForFaceting":["category"]}', forwardToReplicas: true }
            });
            await UpdateIndexSettings.receive(context);
            assert.strictEqual(context.requests[0].method, 'PUT');
            assert.deepStrictEqual(context.requests[0].params, { forwardToReplicas: 'true' });
            assert.deepStrictEqual(context.requests[0].data, { attributesForFaceting: ['category'] });
        });
    });
});
