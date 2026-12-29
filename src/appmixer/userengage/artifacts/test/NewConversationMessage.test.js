const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../test/utils.js');
const commons = require('../../userengage-commons');
const NewConversationMessage = require('../../conversations/NewConversationMessage/NewConversationMessage');

describe('userengage NewConversationMessage', () => {

    let context;
    let messages;
    let requestStub;

    beforeEach(() => {
        context = testUtils.createMockContext({ auth: { apiKey: 'key' }, properties: { conversation: 42 } });
        context.state = {};
        context.saveState = sinon.stub().callsFake(async state => { context.state = state; });
        messages = [{ id: 1, 'source_context': {} }];
        requestStub = sinon.stub(commons, 'getUserengageRequest').callsFake(async () => ({ results: { messages } }));
    });

    afterEach(() => sinon.restore());

    it('emits new messages of the selected conversation', async () => {
        await NewConversationMessage.tick(context);
        sinon.assert.calledOnceWithExactly(requestStub, 'key', 'channels/42', 'GET');
        sinon.assert.notCalled(context.sendJson);
        assert.deepEqual(context.state.knownMessages, [1]);

        messages = [{ id: 2, 'source_context': { url: 'x' } }, ...messages];
        await NewConversationMessage.tick(context);
        sinon.assert.calledOnceWithExactly(
            context.sendJson, { id: 2, 'source_context': '{"url":"x"}' }, 'message');
        assert.deepEqual(context.state.knownMessages, [2, 1]);
    });
});
