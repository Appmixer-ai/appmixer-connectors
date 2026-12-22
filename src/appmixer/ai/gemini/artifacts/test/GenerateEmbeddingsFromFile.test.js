const assert = require('assert');
const { Readable } = require('stream');
const Module = require('module');
const testUtils = require('../../../../../../test/utils.js');

/* eslint-disable no-underscore-dangle */

const COMPONENT = '../../GenerateEmbeddingsFromFile/GenerateEmbeddingsFromFile';

class FakeOpenAI {
    constructor() {
        this.embeddings = {
            create: async ({ input }) => ({ data: input.map((_, i) => ({ embedding: [i, i + 1] })) })
        };
    }
}

describe('ai.gemini GenerateEmbeddingsFromFile', () => {

    let component;
    let originalLoad;

    beforeEach(() => {
        originalLoad = Module._load;
        Module._load = function(request) {
            return request === 'openai' ? { OpenAI: FakeOpenAI } : originalLoad.apply(this, arguments);
        };
        delete require.cache[require.resolve(COMPONENT)];
        component = require(COMPONENT);
    });

    afterEach(() => {
        Module._load = originalLoad;
        delete require.cache[require.resolve(COMPONENT)];
    });

    it('sends the embeddings of the file', async () => {
        const context = testUtils.createMockContext({
            messages: { in: { content: { fileId: 'file-1' } } },
            auth: { apiKey: 'key' },
            getFileReadStream: async () => Readable.from([Buffer.from('some text')]),
            getFileInfo: async fileId => ({ fileId })
        });

        await component.receive(context);

        assert.deepEqual(context.sendJson.args, [[{
            embeddings: [{ text: 'some text', vector: [0, 1], index: 0 }],
            firstVector: [0, 1]
        }, 'out']]);
    });

    it('throws CancelError before reading the file when fileId is missing', async () => {
        const context = testUtils.createMockContext({ messages: { in: { content: {} } }, auth: { apiKey: 'key' } });

        await assert.rejects(component.receive(context), context.CancelError);
        assert.equal(context.getFileReadStream.callCount, 0);
    });
});
