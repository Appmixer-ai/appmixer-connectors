'use strict';
/* eslint-disable no-underscore-dangle */

// google.bigquery NewRow / UpdatedRow: issue Appmixer-ai/appmixer-components#2837.
// UpdatedRow never passed its lock to the stream helper, so every result set of >= concurrency
// (100) rows failed with "Cannot read properties of undefined (reading 'extend')" and
// updatedSince never advanced. Lock extension and unlock were also not awaited.

const assert = require('assert');
const path = require('path');
const Module = require('module');
const { Readable } = require('stream');
const sinon = require('sinon');

const BIGQUERY_DIR = path.join(__dirname, '../..');

describe('google.bigquery NewRow / UpdatedRow lock handling', function() {

    let originalLoad;
    let rows;
    let createQueryJob;
    let NewRow;
    let UpdatedRow;

    before(function() {
        // The connector's dependencies are installed per connector; replace them with fakes.
        createQueryJob = sinon.stub().callsFake(async () => [{
            getQueryResultsStream: () => Readable.from(rows, { objectMode: true })
        }]);
        const fakes = {
            '@google-cloud/bigquery': {
                BigQuery: function BigQuery() {
                    this.createQueryJob = createQueryJob;
                }
            },
            '@googleapis/oauth2': {
                auth: { OAuth2: function OAuth2() { this.setCredentials = () => {}; } }
            },
            'google-auth-library': {
                OAuth2Client: function OAuth2Client() { this.setCredentials = () => {}; }
            },
            bluebird: Promise
        };
        originalLoad = Module._load;
        Module._load = function(request, ...rest) {
            if (Object.prototype.hasOwnProperty.call(fakes, request)) return fakes[request];
            return originalLoad.call(this, request, ...rest);
        };
        NewRow = require(path.join(BIGQUERY_DIR, 'NewRow/NewRow.js'));
        UpdatedRow = require(path.join(BIGQUERY_DIR, 'UpdatedRow/UpdatedRow.js'));
    });

    after(function() {
        Module._load = originalLoad;
        const googleDir = path.dirname(BIGQUERY_DIR);
        Object.keys(require.cache)
            .filter(file => file.startsWith(googleDir))
            .forEach(file => delete require.cache[file]);
    });

    let context;
    let lock;
    let state;

    const makeRows = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: 'row ' + (i + 1) }));

    beforeEach(function() {
        rows = makeRows(250);
        createQueryJob.resetHistory();
        state = { started: true, updatedSince: 1000 };
        lock = {
            extend: sinon.stub().resolves(),
            unlock: sinon.stub().resolves()
        };
        context = {
            componentId: 'component-1',
            auth: { accessToken: 'token' },
            config: {},
            properties: { query: 'SELECT * FROM t WHERE updated > ?', idField: 'id', projectId: 'p', storeId: 'store-1' },
            lock: sinon.stub().resolves(lock),
            log: sinon.stub().resolves(),
            stateGet: sinon.stub().callsFake(async key => state[key]),
            stateSet: sinon.stub().callsFake(async (key, value) => { state[key] = value; }),
            store: {
                set: sinon.stub().resolves(),
                registerWebhook: sinon.stub().resolves()
            }
        };
    });

    const components = () => [['UpdatedRow', UpdatedRow], ['NewRow', NewRow]];

    for (const name of ['UpdatedRow', 'NewRow']) {
        const component = () => components().find(([n]) => n === name)[1];

        describe(name + '.tick', function() {

            it('stores a result set larger than concurrency, extends the lock per batch and advances updatedSince', async function() {
                await component().tick(context);

                assert.strictEqual(context.store.set.callCount, 250);
                assert.strictEqual(lock.extend.callCount, 2, 'one extension per full batch of 100 rows');
                assert.strictEqual(lock.extend.firstCall.args[0], 1000 * 60 * 2);
                assert(state.updatedSince > 1000, 'updatedSince advanced');
                assert.strictEqual(lock.unlock.callCount, 1);
            });

            it('honours config.concurrency and config.lockExtendTime', async function() {
                context.config = { concurrency: '50', lockExtendTime: '30000' };
                await component().tick(context);

                assert.strictEqual(lock.extend.callCount, 5);
                assert(lock.extend.alwaysCalledWithExactly(30000));
            });

            it('stops when the lock cannot be extended and leaves updatedSince where it was', async function() {
                lock.extend.rejects(new Error('lock lost'));

                await assert.rejects(component().tick(context), /lock lost/);

                assert.strictEqual(state.updatedSince, 1000, 'updatedSince not advanced');
                assert(context.store.set.callCount < 250, 'reading stopped after the failed extension');
                assert.strictEqual(lock.unlock.callCount, 1, 'lock released');
            });

            it('awaits unlock before tick resolves', async function() {
                let unlocked = false;
                lock.unlock.callsFake(() => new Promise(resolve => setImmediate(() => {
                    unlocked = true;
                    resolve();
                })));
                await component().tick(context);
                assert.strictEqual(unlocked, true);
            });

            it('rejects when a store write fails and does not advance updatedSince', async function() {
                context.store.set.onCall(120).rejects(new Error('store down'));

                await assert.rejects(component().tick(context), /store down/);
                assert.strictEqual(state.updatedSince, 1000);
                assert.strictEqual(lock.unlock.callCount, 1);
            });

            it('first run (startRoutine) passes the lock through for large result sets', async function() {
                state = {};
                await component().tick(context);

                assert.strictEqual(context.store.set.callCount, 250);
                assert.strictEqual(lock.extend.callCount, 2);
                assert.strictEqual(state.started, true);
                assert.strictEqual(context.store.registerWebhook.callCount, 1);
                assert.strictEqual(lock.unlock.callCount, 1);
            });
        });
    }
});
