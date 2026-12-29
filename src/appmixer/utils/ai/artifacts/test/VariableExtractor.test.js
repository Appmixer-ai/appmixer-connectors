const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../../test/utils.js');
const VariableExtractor = require('../../VariableExtractor/VariableExtractor');

const VARIABLES = {
    ADD: [
        { name: 'fullName', dataType: 'string' },
        { name: 'age', dataType: 'number' },
        { name: 'isEmployed', dataType: 'boolean' }
    ]
};

describe('utils.ai VariableExtractor', () => {
    let context;

    beforeEach(() => {
        context = testUtils.createMockContext();
        context.config = { apiKey: 'test-api-key' };
        context.httpRequest.post = sinon.stub().resolves({
            data: {
                choices: [{
                    message: { content: '{"fullName":"Jane Doe","age":34,"isEmployed":true}' }
                }]
            }
        });
        context.messages = {
            in: { content: { text: 'Jane Doe is 34 and works at Acme.', outputVariables: VARIABLES } }
        };
    });

    it('sends a strict JSON schema built from the variables and emits the parsed values', async () => {
        await VariableExtractor.receive(context);

        assert.strictEqual(context.httpRequest.post.callCount, 1);
        const [url, body, options] = context.httpRequest.post.firstCall.args;
        assert.strictEqual(url, 'https://api.openai.com/v1/chat/completions');
        assert.strictEqual(body.model, 'gpt-4o');
        assert.strictEqual(body.messages[1].content, 'Jane Doe is 34 and works at Acme.');
        assert.deepStrictEqual(body.response_format.json_schema.schema, {
            type: 'object',
            properties: {
                fullName: { type: 'string' },
                age: { type: 'number' },
                isEmployed: { type: 'boolean' }
            },
            required: ['fullName', 'age', 'isEmployed'],
            additionalProperties: false
        });
        assert.strictEqual(body.response_format.json_schema.strict, true);
        assert.strictEqual(options.headers.Authorization, 'Bearer test-api-key');
        assert.deepStrictEqual(context.sendJson.firstCall.args,
            [{ fullName: 'Jane Doe', age: 34, isEmployed: true }, 'out']);
    });

    it('uses the VariableExtractorModel config value when set', async () => {
        context.config.VariableExtractorModel = 'gpt-4o-mini';
        await VariableExtractor.receive(context);
        assert.strictEqual(context.httpRequest.post.firstCall.args[1].model, 'gpt-4o-mini');
    });

    it('accepts Output Variables given as a JSON string', async () => {
        context.messages.in.content.outputVariables = JSON.stringify(VARIABLES);
        await VariableExtractor.receive(context);
        const schema = context.httpRequest.post.firstCall.args[1].response_format.json_schema.schema;
        assert.deepStrictEqual(schema.required, ['fullName', 'age', 'isEmployed']);
    });

    it('generates output port options without calling OpenAI or needing an API key', async () => {
        context.config = {};
        context.properties = { generateOutputPortOptions: true };
        context.messages.in.content.text = 'dummy';
        await VariableExtractor.receive(context);

        assert.strictEqual(context.httpRequest.post.callCount, 0);
        assert.deepStrictEqual(context.sendJson.firstCall.args, [[
            { value: 'fullName', label: 'fullName', schema: { type: 'string' } },
            { value: 'age', label: 'age', schema: { type: 'number' } },
            { value: 'isEmployed', label: 'isEmployed', schema: { type: 'boolean' } }
        ], 'out']);
    });

    it('reads the content of a text file when Text is empty', async () => {
        context.messages.in.content = { file: 'file-1', outputVariables: VARIABLES };
        context.getFileInfo = sinon.stub().resolves({ filename: 'person.txt', contentType: 'text/plain' });
        context.loadFile = sinon.stub().resolves(Buffer.from('John Smith, 41, unemployed.'));
        await VariableExtractor.receive(context);
        assert.strictEqual(context.httpRequest.post.firstCall.args[1].messages[1].content,
            'John Smith, 41, unemployed.');
    });

    it('rejects a binary file', async () => {
        context.messages.in.content = { file: 'file-1', outputVariables: VARIABLES };
        context.getFileInfo = sinon.stub().resolves({ filename: 'photo.png', contentType: 'image/png' });
        context.loadFile = sinon.stub();
        await assert.rejects(VariableExtractor.receive(context), (err) => {
            assert(err instanceof context.CancelError);
            assert.match(err.message, /Unsupported file type/);
            return true;
        });
        assert.strictEqual(context.loadFile.callCount, 0);
        assert.strictEqual(context.httpRequest.post.callCount, 0);
    });

    it('rejects duplicate variable names', async () => {
        context.messages.in.content.outputVariables = {
            ADD: [{ name: 'age', dataType: 'number' }, { name: 'age', dataType: 'string' }]
        };
        await assert.rejects(VariableExtractor.receive(context), /Duplicate variable name/);
        assert.strictEqual(context.httpRequest.post.callCount, 0);
    });

    it('requires at least one variable, and Text or File', async () => {
        context.messages.in.content.outputVariables = { ADD: [{ name: '', dataType: 'string' }] };
        await assert.rejects(VariableExtractor.receive(context), /at least one variable/);

        context.messages.in.content = { outputVariables: VARIABLES };
        await assert.rejects(VariableExtractor.receive(context), /Either Text or File is required/);
        assert.strictEqual(context.httpRequest.post.callCount, 0);
    });

    it('fails with a CancelError when the API key is missing', async () => {
        context.config = {};
        await assert.rejects(VariableExtractor.receive(context), (err) => {
            assert(err instanceof context.CancelError);
            assert.match(err.message, /Missing 'apiKey'/);
            return true;
        });
    });

    it('fails with a CancelError when the model refuses', async () => {
        context.httpRequest.post.resolves({
            data: { choices: [{ message: { content: null, refusal: 'I cannot help with that.' } }] }
        });
        await assert.rejects(VariableExtractor.receive(context), /I cannot help with that/);
        assert.strictEqual(context.sendJson.callCount, 0);
    });
});
