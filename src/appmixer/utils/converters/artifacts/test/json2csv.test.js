'use strict';

const assert = require('assert');
const { Readable } = require('stream');
const converters = require('../../converters');

class CancelError extends Error {}

// Run converters.jsonToCsv (what JSON2CSV calls) on a JSON text and return the CSV text.
async function jsonToCsvText(json) {

    const context = {
        CancelError,
        async getFileReadStream() {
            return Readable.from([Buffer.from(json)]);
        },
        async saveFileStream(filename, stream) {
            let content = '';
            for await (const chunk of stream) content += chunk.toString();
            return { fileId: 'file-1', filename, content };
        }
    };
    const saved = await converters.jsonToCsv(context, { sourceFileId: 'source', newFileName: 'out.csv', jsonPath: '*' });
    return saved.content;
}

describe('utils.converters JSON2CSV input validation', () => {

    it('fails with a clear CancelError when the file contains a JSON object (issue #1545)', async () => {

        await assert.rejects(
            jsonToCsvText('{"name":"Alice","age":30}'),
            err => err instanceof CancelError && /must contain a JSON array of objects/.test(err.message)
                && /contains a JSON object/.test(err.message)
        );
    });

    it('fails when an item of the array is not an object', async () => {

        await assert.rejects(
            jsonToCsvText('[1, 2]'),
            err => err instanceof CancelError && /item 1 is a number/.test(err.message)
        );
    });

    it('still converts an array of objects (header from the keys, one row per object)', async () => {

        const csv = await jsonToCsvText('\n  [{"name":"Alice","age":30},{"name":"Bob","age":25}]');
        assert.ok(csv.startsWith('name,age\nAlice,30\nBob,25\n'), csv);
    });
});
