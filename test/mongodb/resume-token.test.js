'use strict';
/* eslint-disable no-underscore-dangle */ // Module._load is the hook used to stub dependencies.

const assert = require('assert');
const Module = require('module');
const path = require('path');

// The connector's npm dependencies are not installed in the repository root: stub the driver.
let watchCalls;
let nextStream;

const collection = {
    watch: (pipeline, options) => {
        watchCalls.push({ pipeline, options });
        return nextStream;
    }
};

const stubs = {
    mongodb: {
        MongoClient: function() {
            this.connect = async () => {};
            this.close = async () => {};
            this.db = () => ({
                admin: () => ({ command: async () => ({ ok: 1 }) }),
                collection: () => collection
            });
        },
        Timestamp: function(value) {
            this.value = value;
        }
    },
    tmp: { dirSync: () => ({ name: '/tmp/x' }) }
};

const triggers = {
    NewDocument: 'insert',
    UpdatedDocument: 'update',
    DeletedDocument: 'delete'
};

let originalLoad;
const components = {};

before(() => {
    originalLoad = Module._load;
    Module._load = function(request, ...args) {
        if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
        return originalLoad.call(this, request, ...args);
    };
    const dir = path.join(__dirname, '../../src/appmixer/mongodb');
    delete require.cache[require.resolve(path.join(dir, 'common.js'))];
    for (const name of Object.keys(triggers)) {
        const file = path.join(dir, 'db', name, name + '.js');
        delete require.cache[require.resolve(file)];
        components[name] = require(file);
    }
});

after(() => {
    Module._load = originalLoad;
    delete process.MONGO_CONNECTOR_OPEN_CONNECTIONS;
});

function createContext(state) {
    const logs = [];
    const sent = [];
    return {
        logs,
        sent,
        state,
        flowId: 'flow',
        componentId: 'component',
        auth: { connectionUri: 'mongodb://localhost:27017', database: 'db' },
        properties: { collection: 'items' },
        config: { changeStreamsTimeout: 1 },
        service: { stateSet: async () => {}, stateUnset: async () => {} },
        stateGet: async (key) => state[key],
        stateSet: async (key, value) => { state[key] = value; },
        stateUnset: async (key) => { delete state[key]; },
        lock: async () => ({ unlock: async () => {}, extend: () => {} }),
        log: async (entry) => { logs.push(entry); },
        sendJson: async (data, port) => { sent.push({ data, port }); }
    };
}

function failingStream(err) {
    return {
        tryNext: async () => { throw err; },
        close: async () => {}
    };
}

function staleTokenError() {
    const err = new Error('PlanExecutor error during aggregation :: caused by :: cannot resume stream; the resume token was not found.');
    err.code = 280;
    err.codeName = 'ChangeStreamFatalError';
    return err;
}

for (const [name, operation] of Object.entries(triggers)) {

    describe(`mongodb ${name} resume token`, () => {

        beforeEach(() => {
            watchCalls = [];
            nextStream = { tryNext: async () => null, close: async () => {} };
        });

        it('start() drops the resume token of an earlier run on a replica set', async () => {

            const context = createContext({ resumeToken: 'STALE' });

            await components[name].start(context);

            assert.strictEqual(context.state.resumeToken, undefined);
            assert.strictEqual(context.state.isReplicaSet, true);
            assert.strictEqual(typeof context.state.startAtOperationTime, 'number');
        });

        it('tick() drops a resume token the database does not know and watches from now', async () => {

            const context = createContext({
                connectionId: `client:${name}:stale`,
                isReplicaSet: true,
                resumeToken: 'STALE',
                startAtOperationTime: 1
            });
            nextStream = failingStream(staleTokenError());

            await components[name].tick(context);

            assert.deepStrictEqual(watchCalls[0].options, { startAfter: { _data: 'STALE' } });
            assert.strictEqual(context.state.resumeToken, undefined);
            assert.ok(context.state.startAtOperationTime > 1);
            assert.strictEqual(context.logs.length, 1);
            assert.strictEqual(context.logs[0].step, 'resumeTokenReset');
        });

        it('tick() resumes from a stored token and stores the next one', async () => {

            const context = createContext({
                connectionId: `client:${name}:resume`,
                isReplicaSet: true,
                resumeToken: 'T1'
            });
            let events = [{ fullDocument: { _id: 'a' }, documentKey: { _id: 'a' }, updateDescription: {} }];
            nextStream = {
                tryNext: async () => events.shift() || null,
                resumeToken: { _data: 'T2' },
                close: async () => {}
            };

            await components[name].tick(context);

            assert.deepStrictEqual(watchCalls[0].pipeline, [{ $match: { operationType: operation } }]);
            assert.deepStrictEqual(watchCalls[0].options, { startAfter: { _data: 'T1' } });
            assert.strictEqual(context.sent.length, 1);
            assert.strictEqual(context.state.resumeToken, 'T2');
            events = [];
        });

        it('tick() returns and closes the stream when there are no more changes', async () => {

            const context = createContext({
                connectionId: `client:${name}:idle`,
                isReplicaSet: true,
                startAtOperationTime: 1
            });
            let closed = false;
            let calls = 0;
            nextStream = {
                // A stream that would block forever with hasNext() reports "nothing now" with tryNext().
                hasNext: () => new Promise(() => {}),
                tryNext: async () => { calls++; return null; },
                resumeToken: { _data: 'POST_BATCH' },
                close: async () => { closed = true; }
            };

            await components[name].tick(context);

            assert.strictEqual(calls, 1);
            assert.strictEqual(closed, true);
            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.state.resumeToken, 'POST_BATCH');
        });

        it('tick() still fails on other errors', async () => {

            const context = createContext({
                connectionId: `client:${name}:other`,
                isReplicaSet: true,
                resumeToken: 'T1'
            });
            const err = new Error('connection refused');
            nextStream = failingStream(err);

            await assert.rejects(() => components[name].tick(context), /connection refused/);
            assert.strictEqual(context.state.resumeToken, 'T1');
        });
    });
}
