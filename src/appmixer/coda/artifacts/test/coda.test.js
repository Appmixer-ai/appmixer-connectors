'use strict';

const assert = require('assert');

const lib = require('../../lib');
const auth = require('../../auth');
const CreateRow = require('../../core/CreateRow/CreateRow');
const UpdateRow = require('../../core/UpdateRow/UpdateRow');
const FindRows = require('../../core/FindRows/FindRows');
const GetRow = require('../../core/GetRow/GetRow');
const CreatePage = require('../../core/CreatePage/CreatePage');
const TriggerAutomation = require('../../core/TriggerAutomation/TriggerAutomation');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const ListTables = require('../../core/ListTables/ListTables');
const NewRow = require('../../core/NewRow/NewRow');
const UpdatedRow = require('../../core/UpdatedRow/UpdatedRow');

class CancelError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CancelError';
    }
}

const API = 'https://docs.superhuman.com/apis/v1';

const httpError = (status) => {
    const err = new Error('Request failed with status code ' + status);
    err.response = { status, headers: {}, data: {} };
    return err;
};

// A response of an Error makes httpRequest reject with it.
const createContext = ({ content = {}, properties = {}, state = {}, responses = [] } = {}) => {

    const context = {
        auth: { apiKey: 'token-123' },
        config: {},
        properties,
        state: { ...state },
        componentId: 'component-1',
        messages: { in: { content } },
        CancelError,
        requests: [],
        sent: [],
        cache: {},
        async httpRequest(options) {
            this.requests.push(options);
            const next = responses.length ? responses.shift() : { data: {} };
            if (next instanceof Error) {
                throw next;
            }
            return { status: 200, headers: {}, ...next };
        },
        async sendJson(data, port) {
            this.sent.push({ data, port });
        },
        async saveState(state) {
            this.state = state;
        },
        async log() {},
        async lock() {
            return { unlock: async () => {} };
        },
        staticCache: {
            get: async key => context.cache[key],
            set: async (key, value) => {
                context.cache[key] = value;
            }
        }
    };
    return context;
};

const rowsUrl = API + '/docs/doc1/tables/grid-1/rows';

describe('appmixer.coda', function() {

    describe('auth', function() {

        it('sends the token as a Bearer token to /whoami', async function() {
            const context = createContext({ responses: [{ data: { name: 'Jane', loginId: 'jane@example.com' } }] });
            context.apiKey = 'token-123';
            const profile = await auth.definition.requestProfileInfo(context);
            assert.strictEqual(context.requests[0].url, API + '/whoami');
            assert.strictEqual(context.requests[0].headers.Authorization, 'Bearer token-123');
            assert.strictEqual(profile.name, 'Jane (jane@example.com)');
        });
    });

    describe('lib', function() {

        it('pins MakeApiCall URLs to the Coda API hosts', function() {
            const context = createContext();
            assert.strictEqual(lib.resolveApiUrl(context, '/docs'), API + '/docs');
            assert.strictEqual(lib.resolveApiUrl(context, 'whoami'), API + '/whoami');
            assert.strictEqual(lib.resolveApiUrl(context, '/apis/v1/docs?limit=1'), API + '/docs?limit=1');
            assert.strictEqual(lib.resolveApiUrl(context, 'https://coda.io/apis/v1/docs'), 'https://coda.io/apis/v1/docs');
            assert.throws(() => lib.resolveApiUrl(context, 'https://evil.example/apis/v1/docs'), CancelError);
            assert.throws(() => lib.resolveApiUrl(context, '//evil.example/docs'), CancelError);
            assert.throws(() => lib.resolveApiUrl(context, 'https://user:pass@coda.io/apis/v1/docs'), CancelError);
        });

        it('encodes path segments and refuses dot segments', function() {
            const context = createContext();
            assert.strictEqual(lib.segment(context, 'My Table/2', 'Table'), 'My%20Table%2F2');
            assert.throws(() => lib.segment(context, '..', 'Table'), CancelError);
            assert.throws(() => lib.segment(context, '', 'Table'), /Table is required/);
        });

        it('builds the rows query from a column and a JSON value', function() {
            assert.strictEqual(lib.rowQuery('c-abc', 'Open'), 'c-abc:"Open"');
            assert.strictEqual(lib.rowQuery('Status', 'Open'), '"Status":"Open"');
            assert.strictEqual(lib.rowQuery('c-abc', '12'), 'c-abc:12');
            assert.strictEqual(lib.rowQuery('c-abc', 'true'), 'c-abc:true');
            assert.strictEqual(lib.rowQuery('c-abc', '"12"'), 'c-abc:"12"');
        });

        it('reads key-value cells the way the Designer stores them', function() {
            const context = createContext();
            assert.deepStrictEqual(lib.toCells(context, '{"Name":"Acme","c-abc":5}'), [
                { column: 'Name', value: 'Acme' },
                { column: 'c-abc', value: 5 }
            ]);
            assert.deepStrictEqual(lib.toCells(context, [{ key: 'Name', value: 'Acme' }]), [{ column: 'Name', value: 'Acme' }]);
            assert.throws(() => lib.toCells(context, '{not json'), CancelError);
        });
    });

    describe('row writes', function() {

        it('inserts a row and waits for the mutation', async function() {
            const context = createContext({
                content: { docId: 'doc1', tableId: 'grid-1', cells: '{"Name":"Acme"}' },
                responses: [
                    { status: 202, data: { requestId: 'req-1', addedRowIds: ['i-new'] } },
                    { data: { completed: false } },
                    { data: { completed: true } }
                ]
            });
            const originalSetTimeout = global.setTimeout;
            global.setTimeout = (fn) => originalSetTimeout(fn, 0);
            try {
                await CreateRow.receive(context);
            } finally {
                global.setTimeout = originalSetTimeout;
            }
            const [post, poll1, poll2] = context.requests;
            assert.strictEqual(post.method, 'POST');
            assert.strictEqual(post.url, rowsUrl);
            assert.deepStrictEqual(post.data, { rows: [{ cells: [{ column: 'Name', value: 'Acme' }] }] });
            assert.strictEqual(poll1.url, API + '/mutationStatus/req-1');
            assert.strictEqual(poll2.url, API + '/mutationStatus/req-1');
            assert.deepStrictEqual(context.sent[0].data, {
                requestId: 'req-1', addedRowIds: ['i-new'], completed: true, rowId: 'i-new'
            });
        });

        it('upserts on key columns given as a comma-separated string', async function() {
            const context = createContext({
                content: { docId: 'doc1', tableId: 'grid-1', cells: { Name: 'Acme' }, keyColumns: 'Name, c-x', waitForCompletion: false },
                responses: [{ status: 202, data: { requestId: 'req-2' } }]
            });
            await CreateRow.receive(context);
            assert.deepStrictEqual(context.requests[0].data.keyColumns, ['Name', 'c-x']);
            assert.strictEqual(context.requests.length, 1);
            assert.deepStrictEqual(context.sent[0].data, { requestId: 'req-2', addedRowIds: [], completed: false });
        });

        it('updates a row with PUT and disableParsing', async function() {
            const context = createContext({
                content: { docId: 'doc1', tableId: 'grid-1', rowId: 'i-1', cells: '{"Status":"Done"}', disableParsing: true, waitForCompletion: false },
                responses: [{ status: 202, data: { requestId: 'req-3', id: 'i-1' } }]
            });
            await UpdateRow.receive(context);
            const [put] = context.requests;
            assert.strictEqual(put.method, 'PUT');
            assert.strictEqual(put.url, rowsUrl + '/i-1');
            assert.deepStrictEqual(put.params, { disableParsing: true });
            assert.deepStrictEqual(put.data, { row: { cells: [{ column: 'Status', value: 'Done' }] } });
            assert.deepStrictEqual(context.sent[0].data, { id: 'i-1', requestId: 'req-3', completed: false });
        });

        it('requires cells', async function() {
            const context = createContext({ content: { docId: 'doc1', tableId: 'grid-1', cells: '{}' } });
            await assert.rejects(CreateRow.receive(context), /Cells is required/);
            assert.strictEqual(context.requests.length, 0);
        });
    });

    describe('row reads', function() {

        it('finds rows by column value, one page of 100', async function() {
            const context = createContext({
                content: { docId: 'doc1', tableId: 'grid-1', column: 'Name', value: 'Acme', outputType: 'first' },
                responses: [{ data: { items: [{ id: 'i-1', name: 'Acme' }] } }]
            });
            await FindRows.receive(context);
            assert.deepStrictEqual(context.requests[0].params, { limit: 100, query: '"Name":"Acme"' });
            assert.deepStrictEqual(context.sent[0], { data: { id: 'i-1', name: 'Acme', index: 0, count: 1 }, port: 'out' });
        });

        it('sends notFound when no row matches', async function() {
            const context = createContext({
                content: { docId: 'doc1', tableId: 'grid-1', outputType: 'array' },
                responses: [{ data: { items: [] } }]
            });
            await FindRows.receive(context);
            assert.strictEqual(context.sent[0].port, 'notFound');
        });

        it('gets a row with the value format', async function() {
            const context = createContext({
                content: { docId: 'doc1', tableId: 'Tasks list', rowId: 'i-1', valueFormat: 'rich' },
                responses: [{ data: { id: 'i-1' } }]
            });
            await GetRow.receive(context);
            assert.strictEqual(context.requests[0].url, API + '/docs/doc1/tables/Tasks%20list/rows/i-1');
            assert.deepStrictEqual(context.requests[0].params, { valueFormat: 'rich' });
        });
    });

    describe('other actions', function() {

        it('creates a page with markdown content', async function() {
            const context = createContext({
                content: { docId: 'doc1', name: 'Notes', content: '# Hi', waitForCompletion: false },
                responses: [{ status: 202, data: { id: 'canvas-1', requestId: 'req-4' } }]
            });
            await CreatePage.receive(context);
            assert.deepStrictEqual(context.requests[0].data, {
                name: 'Notes', pageContent: { type: 'canvas', canvasContent: { format: 'markdown', content: '# Hi' } }
            });
            assert.deepStrictEqual(context.sent[0].data, { id: 'canvas-1', requestId: 'req-4', completed: false });
        });

        it('refuses a non-object automation payload', async function() {
            const context = createContext({ content: { docId: 'doc1', ruleId: 'suite-1', payload: '[1]' } });
            await assert.rejects(TriggerAutomation.receive(context), /Payload must be a JSON object/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('MakeApiCall passes Designer key-value headers and parameters', async function() {
            const context = createContext({
                content: { url: '/docs', method: 'GET', parameters: '{"query":"Roadmap"}', headers: '{"X-Test":"1"}' },
                responses: [{ data: { items: [] } }]
            });
            await MakeApiCall.receive(context);
            const [req] = context.requests;
            assert.strictEqual(req.url, API + '/docs');
            assert.deepStrictEqual(req.params, { query: 'Roadmap' });
            assert.strictEqual(req.headers['X-Test'], '1');
            assert.strictEqual(req.headers.Authorization, 'Bearer token-123');
        });

        it('MakeApiCall never sends the token to another host', async function() {
            const context = createContext({ content: { url: 'https://evil.example/x', method: 'GET' } });
            await assert.rejects(MakeApiCall.receive(context), CancelError);
            assert.strictEqual(context.requests.length, 0);
        });

        it('the tables picker answers an empty list on errors', async function() {
            const context = createContext({
                content: { docId: 'doc1' }, properties: { isSource: true }, responses: [httpError(500)]
            });
            await ListTables.receive(context);
            assert.deepStrictEqual(context.sent[0].data, { items: [] });
        });
    });

    describe('row triggers', function() {

        const row = (id, createdAt, updatedAt) => ({
            id, name: id, createdAt, updatedAt: updatedAt || createdAt, values: {}
        });
        const properties = { docId: 'doc1', tableId: 'grid-1' };

        it('New Row records the table first and emits rows added later', async function() {
            const context = createContext({
                properties,
                responses: [
                    { data: { id: 'doc1' } },
                    { data: { items: [row('i-1', '2026-11-20T10:00:00.000Z')], nextPageToken: 'p2' } },
                    { data: { items: [row('i-2', '2026-11-20T11:00:00.000Z')], nextSyncToken: 's1' } },
                    {
                        data: {
                            items: [
                                row('i-1', '2026-11-20T10:00:00.000Z', '2026-11-21T09:00:00.000Z'),
                                row('i-3', '2026-11-21T10:00:00.000Z')
                            ],
                            nextSyncToken: 's2'
                        }
                    }
                ]
            });
            await NewRow.tick(context);
            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.state.syncToken, 's1');
            assert.strictEqual(context.requests[2].params.pageToken, 'p2');

            await NewRow.tick(context);
            assert.strictEqual(context.requests[3].params.syncToken, 's1');
            assert.deepStrictEqual(context.sent.map(item => item.data.id), ['i-3']);
            assert.strictEqual(context.state.syncToken, 's2');
        });

        it('Updated Row emits edited rows, not rows just added', async function() {
            const context = createContext({
                properties,
                state: {
                    docInput: 'doc1', tableId: 'grid-1', docId: 'doc1', syncToken: 's1',
                    createdFloor: '2026-11-20T11:00:00.000Z', updatedFloor: '2026-11-20T11:00:00.000Z'
                },
                responses: [{
                    data: {
                        items: [
                            row('i-1', '2026-11-20T10:00:00.000Z', '2026-11-21T09:00:00.000Z'),
                            row('i-3', '2026-11-21T10:00:00.000Z', '2026-11-21T10:00:01.000Z')
                        ],
                        nextSyncToken: 's2'
                    }
                }]
            });
            await UpdatedRow.tick(context);
            assert.deepStrictEqual(context.sent.map(item => item.data.id), ['i-1']);
        });

        it('starts a new baseline when the sync token is rejected', async function() {
            const context = createContext({
                properties,
                state: { docInput: 'doc1', tableId: 'grid-1', docId: 'doc1', syncToken: 'old' },
                responses: [httpError(400)]
            });
            await NewRow.tick(context);
            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.state.syncToken, undefined);
            assert.strictEqual(context.state.docId, 'doc1');
        });

        it('resolves a doc given by its exact name', async function() {
            const context = createContext({
                properties: { docId: 'Appmixer E2E', tableId: 'E2E Tasks' },
                responses: [
                    httpError(404),
                    { data: { items: [{ id: 'doc9', name: 'Appmixer E2E (old)' }, { id: 'doc7', name: 'Appmixer E2E' }] } },
                    { data: { items: [row('i-1', '2026-11-20T10:00:00.000Z')] } }
                ]
            });
            await NewRow.test(context);
            assert.strictEqual(context.requests[1].params.query, 'Appmixer E2E');
            assert.strictEqual(context.requests[2].url, API + '/docs/doc7/tables/E2E%20Tasks/rows');
            assert.strictEqual(context.sent[0].data.id, 'i-1');
        });

        it('test() throws when the table is empty', async function() {
            const context = createContext({ properties, responses: [{ data: { id: 'doc1' } }, { data: { items: [] } }] });
            await assert.rejects(UpdatedRow.test(context), /no rows yet/);
        });
    });
});
