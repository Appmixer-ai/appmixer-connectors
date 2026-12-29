'use strict';
const { MongoClient, Timestamp } = require('mongodb');
const fs = require('fs');
const tmp = require('tmp');

let MONGO_CONNECTOR_OPEN_CONNECTIONS;
if (process.MONGO_CONNECTOR_OPEN_CONNECTIONS) {
    MONGO_CONNECTOR_OPEN_CONNECTIONS = process.MONGO_CONNECTOR_OPEN_CONNECTIONS;
} else {
    process.MONGO_CONNECTOR_OPEN_CONNECTIONS = MONGO_CONNECTOR_OPEN_CONNECTIONS = {};
}

module.exports = {

    async getClient(context, flowId, componentId, connectionUri, auth, connId) {
        let tmpFile;
        let tmpDir;
        connectionUri = connectionUri || context.auth.connectionUri;

        let connectionId = connId || `client:${flowId}:${componentId}:${Math.random().toString(36).substring(7)}`;

        await context.service.stateSet(connectionId, {
            flowId,
            componentId,
            connectionUri,
            auth
        });

        if (connectionId && MONGO_CONNECTOR_OPEN_CONNECTIONS[connectionId]) {
            return {
                client: MONGO_CONNECTOR_OPEN_CONNECTIONS[connectionId],
                connectionId
            };
        }

        const options = {};

        // Apply TLS settings based on auth or direct context
        const tlsCAFileContent = auth.tlsCAFileContent;
        const tlsAllowInvalidHostnames = auth.tlsAllowInvalidHostnames;
        const tlsAllowInvalidCertificates = auth.tlsAllowInvalidCertificates;

        if (tlsCAFileContent) {
            options.tls = true;
            options.tlsCAFileContent = tlsCAFileContent;
        }
        if (tlsAllowInvalidHostnames === 'true') {
            options.tlsAllowInvalidHostnames = true;
        }
        if (tlsAllowInvalidCertificates === 'true') {
            options.tlsAllowInvalidCertificates = true;
        }

        // Handle TLS certificate files
        if (options.tls && options.tlsCAFileContent) {
            try {
                tmpDir = tmp.dirSync();
                tmpFile = `${tmpDir.name}/key.crt`;
                fs.writeFileSync(tmpFile, options.tlsCAFileContent);
                options.tlsCAFile = tmpFile;
                // Not a driver option: the driver rejects it ("option tlscafilecontent is not supported").
                delete options.tlsCAFileContent;
            } catch (err) {
                await context.service.stateUnset(connectionId);
                throw new Error(`Failed to create TLS certificate: ${err.message}`);
            }
        }

        try {
            // Create a new MongoDB client
            const client = new MongoClient(connectionUri, options);
            // Connect to MongoDB
            await client.connect();
            MONGO_CONNECTOR_OPEN_CONNECTIONS[connectionId] = client;

            return {
                client,
                connectionId
            };
        } catch (err) {
            await context.service.stateUnset(connectionId);
            throw new Error(`Failed to connect to MongoDB: ${err.message}`);
        } finally {
            if (tmpDir) {
                fs.rm(tmpDir.name, { recursive: true }, () => {});
            }
        }
    },

    getCollection(client, dbName, collectionName) {
        const db = client.db(dbName);
        return db.collection(collectionName);
    },

    async getReplicaSetStatus(client) {
        const db = client.db('admin');
        try {
            await db.admin().command({ replSetGetStatus: 1 });
            return true;
        } catch (error) {
            return false;
        }
    },

    getChangeStream(operation, collection, { startAtOperationTime, resumeToken }) {
        const matchStage = {
            $match: { 'operationType': operation }
        };

        const options = {};
        if (resumeToken) {
            options.startAfter = { _data: resumeToken };
        } else if (startAtOperationTime) {
            options.startAtOperationTime = new Timestamp({ t: startAtOperationTime, i: 1 });
        }

        return collection.watch([matchStage], options);
    },

    async ensureStore(context, name, storeId) {
        const stateStoreId = await context.stateGet('storeId');
        let returnStoreId = storeId || stateStoreId;

        if (!storeId) {
            try {
                const newStoreResponse = await context.callAppmixer({
                    endPoint: '/stores',
                    method: 'POST',
                    body: { name }
                });
                returnStoreId = newStoreResponse.storeId;
            } catch (err) {
                if (!err.message.includes('duplicate key error')) {
                    throw err;
                }
                const stores = await context.callAppmixer({
                    endPoint: '/stores',
                    method: 'GET'
                });
                const selectedStore = stores.find(store => store.name === name);
                returnStoreId = selectedStore.storeId;
            }
        }
        await context.stateSet('storeId', returnStoreId);
        return returnStoreId;
    },

    async setOperationalTimestamp(context) {
        const ts = Math.floor(Date.now() / 1000);
        await context.stateSet('startAtOperationTime', ts);
    },

    // Code 280 (ChangeStreamFatalError, "cannot resume stream; the resume token was not found"):
    // the stored resume token is not in the oplog of the cluster the account points to now (the
    // account was switched to another cluster, a restore, a migration). Resuming from it fails on
    // every tick, so the trigger never recovers on its own.
    isStaleResumeTokenError(err) {
        return !!err && (err.code === 280 || err.codeName === 'ChangeStreamFatalError');
    },

    // Drop the stale resume token and watch from now on, so the next tick opens the change stream
    // with a fresh startAtOperationTime instead of failing again.
    async resetChangeStreamPosition(context, err) {
        await context.stateUnset('resumeToken');
        await module.exports.setOperationalTimestamp(context);
        await context.log({
            step: 'resumeTokenReset',
            message: 'The stored change stream resume token is not valid for this database (was the connection changed?). ' +
                'Watching for changes from now on; changes made before this point are not emitted.',
            error: err.message
        });
    },

    // Emit the changes the stream has now and return, so tick() ends and the next tick continues.
    // hasNext() waits for the next change indefinitely: the tick never returned, held the lock, and
    // stopping the flow waited for it until the client was closed under it ("Operation interrupted
    // because client was closed", "Polling timed out calling tick method"). tryNext() returns null
    // once the server has no more changes (one getMore, bounded by the server's maxAwaitTimeMS).
    // The resume token is stored after every change and after the last (possibly empty) batch:
    // the post-batch token moves the position forward even when nothing matched, so the next tick
    // does not scan the oplog from the flow start again.
    async readChangeStream(context, changeStream, emit) {
        try {
            let change;
            while ((change = await changeStream.tryNext()) !== null) {
                await emit(change);
                await context.stateSet('resumeToken', changeStream.resumeToken['_data']);
            }
            const token = changeStream.resumeToken && changeStream.resumeToken['_data'];
            if (token) await context.stateSet('resumeToken', token);
        } finally {
            await changeStream.close();
        }
    },

    async processDocuments({ lock, client, context, storeId, docIds }) {
        const db = client.db(context.auth.database);
        const collection = db.collection(context.properties.collection);
        const cursor = await collection.find();

        for await (const doc of cursor) {
            const jsonDoc = JSON.parse(JSON.stringify(doc));
            await context.store.set(storeId, jsonDoc['_id'], jsonDoc);
            if (docIds) docIds.push(jsonDoc['_id']);
            if (lock) lock.extend(parseInt(context.config.lockExtendTime, 10) || 1000 * 60 * 2);
        }
    },

    // Read-only fetch of the newest document in the configured collection.
    // Shared by every trigger's test() (Flow Test Mode). Opens its own short-lived
    // client and closes it; does NOT touch any state, change stream or resume token.
    async fetchLatestDocument(context) {
        // test() must not write connector state. getClient()/closeClient() persist state via
        // context.service.stateSet/stateUnset, so use a short-lived client (getClientForAuth) that
        // only opens a connection and is closed directly here, touching no state.
        const client = await module.exports.getClientForAuth(context.auth);

        try {
            const collection = module.exports.getCollection(
                client, context.auth.database, context.properties.collection
            );
            // Newest document first; mirrors the same find()+JSON normalization
            // path tick()/processDocuments() use to shape emitted documents.
            const doc = await collection.findOne({}, { sort: { _id: -1 } });
            if (!doc) return null;
            return JSON.parse(JSON.stringify(doc));
        } finally {
            await client.close();
        }
    },

    async closeClient(context, connectionId) {
        await context.service.stateUnset(connectionId);
        const client = MONGO_CONNECTOR_OPEN_CONNECTIONS[connectionId];
        if (!client) return;
        await client.close();
        delete MONGO_CONNECTOR_OPEN_CONNECTIONS[connectionId];
    },

    async getClientForAuth(context) {
        let tmpFile;
        let tmpDir;
        const connectionUri = context.connectionUri;
        const options = {};

        const tlsCAFileContent = context.tlsCAFileContent;
        const tlsAllowInvalidHostnames = context.tlsAllowInvalidHostnames;
        const tlsAllowInvalidCertificates = context.tlsAllowInvalidCertificates;

        if (tlsCAFileContent) {
            options.tls = true;
            options.tlsCAFileContent = tlsCAFileContent;
        }
        if (tlsAllowInvalidHostnames === 'true') {
            options.tlsAllowInvalidHostnames = true;
        }
        if (tlsAllowInvalidCertificates === 'true') {
            options.tlsAllowInvalidCertificates = true;
        }

        if (options.tls && options.tlsCAFileContent) {
            tmpDir = tmp.dirSync();
            tmpFile = `${tmpDir.name}/key.crt`;
            fs.writeFileSync(tmpFile, options.tlsCAFileContent);
            options.tlsCAFile = tmpFile;
            // Not a driver option: the driver rejects it ("option tlscafilecontent is not supported").
            delete options.tlsCAFileContent;
        }

        try {
            const client = new MongoClient(connectionUri, options);
            await client.connect();
            return client;  // Temporary client returned directly for auth
        } finally {
            if (tmpDir) {
                fs.rm(tmpDir.name, { recursive: true }, () => {});
            }
        }
    },
    listConnections() {
        return MONGO_CONNECTOR_OPEN_CONNECTIONS;
    },
    async waitForConnectionId(context, maxWaitTime = 10000) {
        let connectionId = await context.stateGet('connectionId');

        if (!connectionId) {
            await context.log({ step: 'connecting', message: 'Connection to MongoDB not yet established. Waiting for connectionId.' });

            const checkStartTime = new Date();

            await new Promise((resolve, reject) => {
                const intervalId = setInterval(async () => {
                    connectionId = await context.stateGet('connectionId');

                    if (connectionId) {
                        clearInterval(intervalId);
                        await context.log({ step: 'connected', message: 'Connection to MongoDB established.' });
                        resolve();
                    } else if (new Date() - checkStartTime > maxWaitTime) {
                        clearInterval(intervalId);
                        reject(new Error('Connection to MongoDB not established within the timeout period.'));
                    }
                }, 500);
            });
        }

        return connectionId;
    }
};
