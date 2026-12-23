const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../../test/utils.js');
const lib = require('../../lib');
const TransformTextToJSON = require('../../TransformTextToJSON/TransformTextToJSON');

describe('ai.gemini TransformTextToJSON', () => {
    let context;
    beforeEach(() => {
        context = testUtils.createMockContext();
        context.messages = { in: { content: { jsonSchema: '{invalid}' } } };
    });

    it('should throw context.CancelError for invalid JSON schema', async () => {
        let threw = false;
        try {
            await TransformTextToJSON.receive(context);
        } catch (err) {
            threw = true;
            assert(err instanceof context.CancelError, 'Should throw context.CancelError');
        }
        assert(threw, 'Should throw for invalid JSON schema');
    });

    it('should throw context.CancelError for invalid JSON schema when text is set', async () => {
        context.messages.in.content.text = 'John is 25';
        await assert.rejects(TransformTextToJSON.receive(context), /Invalid JSON schema/);
    });

    it('should throw context.CancelError when the JSON schema is missing', async () => {
        context.messages.in.content = { text: 'John is 25' };
        await assert.rejects(TransformTextToJSON.receive(context), /Output JSON Schema is required/);
    });

    it('should send the extracted JSON', async () => {
        const schema = { type: 'object', properties: { age: { type: 'number' } } };
        context.messages.in.content = { text: 'John is 25', jsonSchema: JSON.stringify(schema), model: 'm' };
        const stub = sinon.stub(lib, 'transformTextToJSON').resolves({ age: 25 });

        await TransformTextToJSON.receive(context);

        assert.deepEqual(stub.getCall(0).args[1], { prompt: 'John is 25', jsonSchema: schema, model: 'm' });
        sinon.assert.calledOnceWithExactly(context.sendJson, { json: { age: 25 } }, 'out');
        stub.restore();
    });

    it('should return the output port options', async () => {
        context.properties = { generateOutputPortOptions: true };
        context.messages.in.content = { text: 'dummy', jsonSchema: '{"type":"object"}' };

        await TransformTextToJSON.receive(context);

        assert.deepEqual(context.sendJson.getCall(0).args[0].map(o => o.value), ['json', 'text']);
    });
});
