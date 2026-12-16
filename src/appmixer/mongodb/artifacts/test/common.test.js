'use strict';

const assert = require('assert');
const { Timestamp } = require('mongodb');
const common = require('../../common');

describe('mongodb common.js', function() {

    describe('getChangeStream()', function() {

        const watchOptions = (resume) => {
            const collection = { watch: (pipeline, options) => ({ pipeline, options }) };
            return common.getChangeStream('insert', collection, resume);
        };

        it('starts at the stored operation time (seconds, increment 1)', function() {
            const { pipeline, options } = watchOptions({ startAtOperationTime: 1797300000 });
            assert.deepStrictEqual(pipeline, [{ $match: { operationType: 'insert' } }]);
            assert.ok(options.startAtOperationTime instanceof Timestamp);
            assert.strictEqual(options.startAtOperationTime.t, 1797300000);
            assert.strictEqual(options.startAtOperationTime.i, 1);
        });

        it('resumes after the stored resume token, ignoring the operation time', function() {
            const { options } = watchOptions({ resumeToken: '8264ABC', startAtOperationTime: 1797300000 });
            assert.deepStrictEqual(options, { startAfter: { _data: '8264ABC' } });
        });
    });

    describe('getClientForAuth()', function() {

        it('accepts a TLS CA File (the content is not passed to the driver as an option)', async function() {
            this.timeout(10000);
            const CA = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
            await assert.rejects(
                common.getClientForAuth({
                    connectionUri: 'mongodb://127.0.0.1:1/db?serverSelectionTimeoutMS=200',
                    tlsCAFileContent: CA
                }),
                err => {
                    // Before the fix: MongoParseError "option tlscafilecontent is not supported".
                    assert.doesNotMatch(err.message, /tlscafilecontent/i);
                    return true;
                }
            );
        });
    });
});
