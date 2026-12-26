'use strict';
/* eslint-disable no-underscore-dangle */ // Module._load is the hook used to stub dependencies.

const assert = require('assert');
const Module = require('module');
const path = require('path');

const sentPayloads = [];
const producerOptions = [];
const DefaultPartitioner = () => () => 0;
const LegacyPartitioner = () => () => 0;

// The connector's npm dependencies are not installed in the repository root,
// so replace them with stubs that record the configuration passed to kafkajs.
const stubs = {
    kafkajs: {
        Kafka: function(config) {
            this.config = config;
            this.producer = (options) => (producerOptions.push(options), {
                connect: async () => {},
                disconnect: async () => {},
                send: async (payload) => { sentPayloads.push(payload); return []; }
            });
        },
        logLevel: { INFO: 4, DEBUG: 5 },
        CompressionTypes: { Snappy: 2 },
        CompressionCodecs: {},
        Partitioners: { DefaultPartitioner, LegacyPartitioner }
    },
    'kafkajs-snappy': function() {},
    'regex-parser': (s) => new RegExp(s)
};

let connections;
let routes;
let originalLoad;

before(() => {
    originalLoad = Module._load;
    Module._load = function(request, ...args) {
        if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
        return originalLoad.call(this, request, ...args);
    };
    const file = path.join(__dirname, '../../src/appmixer/kafka/connections.js');
    const routesFile = path.join(__dirname, '../../src/appmixer/kafka/routes.js');
    delete require.cache[require.resolve(file)];
    delete require.cache[require.resolve(routesFile)];
    connections = require(file);
    routes = require(routesFile);
});

after(() => {
    Module._load = originalLoad;
});

describe('kafka connections.initClient', () => {

    const context = { config: {}, service: { stateUnset: async () => {} } };

    it('passes TLS CA, key, cert and passphrase to kafkajs as PEM strings', async () => {

        const auth = {
            clientId: 'test',
            brokers: 'broker1:9093, broker2:9093',
            tlsCA: '-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----',
            tlsKey: '-----BEGIN PRIVATE KEY-----\nKEY\n-----END PRIVATE KEY-----',
            tlsCert: '-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----',
            tlsPassphrase: 'secret'
        };

        const client = await connections.initClient(context, auth, 'producer:flow:component:abc');

        assert.deepStrictEqual(client.config.brokers, ['broker1:9093', 'broker2:9093']);
        assert.deepStrictEqual(client.config.ssl, {
            ca: [auth.tlsCA],
            key: auth.tlsKey,
            cert: auth.tlsCert,
            passphrase: 'secret'
        });
    });

    it('keeps rejectUnauthorized next to the certificates', async () => {

        const auth = {
            clientId: 'test',
            brokers: 'broker1:9093',
            tlsCA: 'CA',
            sslRejectUnauthorized: 'false'
        };

        const client = await connections.initClient(context, auth);

        assert.deepStrictEqual(client.config.ssl, { rejectUnauthorized: false, ca: ['CA'] });
    });

    it('drops certificates when SASL is used', async () => {

        const auth = {
            clientId: 'test',
            brokers: 'broker1:9093',
            tlsCA: 'CA',
            tlsKey: 'KEY',
            tlsCert: 'CERT',
            saslMechanism: 'plain',
            saslUsername: 'user',
            saslPassword: 'pass'
        };

        const client = await connections.initClient(context, auth);

        assert.deepStrictEqual(client.config.ssl, {});
        assert.deepStrictEqual(client.config.sasl, { mechanism: 'plain', username: 'user', password: 'pass' });
    });

    it('uses plain ssl flag when no TLS options are set', async () => {

        const client = await connections.initClient(context, { clientId: 'test', brokers: 'b:9092', ssl: 'true' });

        assert.strictEqual(client.config.ssl, true);
    });
});

describe('kafka POST /producers/{connectionId}/send', () => {

    const auth = { clientId: 'test', brokers: 'b:9092' };
    const connectionId = 'producer:flow-1:component-1:abc';

    let state;
    let sendHandler;

    beforeEach(() => {
        state = {};
        sentPayloads.length = 0;
        Object.keys(connections.listConnections()).forEach(id => delete connections.listConnections()[id]);
        const context = {
            config: {},
            log: async () => {},
            service: {
                stateGet: async (key) => state[key] || null,
                stateSet: async (key, value) => { state[key] = JSON.parse(JSON.stringify(value)); },
                stateUnset: async (key) => { delete state[key]; }
            },
            http: {
                router: {
                    register: ({ method, path: routePath, options }) => {
                        if (method === 'POST' && routePath === '/producers/{connectionId}/send') {
                            sendHandler = options.handler;
                        }
                    }
                }
            }
        };
        routes(context);
    });

    const body = () => ({
        topic: 'topic-1',
        messages: [{ value: 'v' }],
        acks: '-1',
        flowId: 'flow-1',
        componentId: 'component-1',
        auth
    });

    it('keeps the flowId in the state when the producer is recreated on another node', async () => {

        // Registered by start() on another node; not open on this one.
        state[connectionId] = { flowId: 'flow-1', componentId: 'component-1', auth };

        await sendHandler({ params: { connectionId }, payload: body() });

        assert.deepStrictEqual(state[connectionId], { flowId: 'flow-1', componentId: 'component-1', auth });
        assert.deepStrictEqual(sentPayloads, [{ topic: 'topic-1', messages: [{ value: 'v' }], acks: '-1' }]);
    });

    it('recreates the producer from the component auth when the state was removed', async () => {

        await sendHandler({ params: { connectionId }, payload: body() });

        assert.deepStrictEqual(state[connectionId], { flowId: 'flow-1', componentId: 'component-1', auth });
        assert.strictEqual(sentPayloads.length, 1);
    });

    it('creates the producer with the kafkajs v2 default partitioner set explicitly', async () => {

        producerOptions.length = 0;

        await sendHandler({ params: { connectionId }, payload: body() });

        assert.strictEqual(producerOptions.length, 1);
        assert.strictEqual(producerOptions[0].createPartitioner, DefaultPartitioner);
    });
});

describe('kafka auth validate', () => {

    it('connects the test producer with the kafkajs v2 default partitioner set explicitly', async () => {

        producerOptions.length = 0;
        const authFile = path.join(__dirname, '../../src/appmixer/kafka/auth.js');
        delete require.cache[require.resolve(authFile)];
        const auth = require(authFile);
        const context = { config: {}, clientId: 'test', brokers: 'b:9092', service: { stateUnset: async () => {} } };

        assert.strictEqual(await auth.definition().validate(context), true);
        assert.strictEqual(producerOptions.length, 1);
        assert.strictEqual(producerOptions[0].createPartitioner, DefaultPartitioner);
    });
});
