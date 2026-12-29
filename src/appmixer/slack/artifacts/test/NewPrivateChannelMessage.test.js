const assert = require('assert');
const sinon = require('sinon');
const { WebClient } = require('@slack/web-api');
const testUtils = require('../../../../../test/utils.js');
const NewPrivateChannelMessage = require('../../list/NewPrivateChannelMessage/NewPrivateChannelMessage');

describe('slack NewPrivateChannelMessage', () => {

    let context;
    let calls;
    let pages;

    beforeEach(() => {
        context = testUtils.createMockContext({ auth: { accessToken: 't' }, properties: { channelId: 'G1' } });
        context.loadState = sinon.stub().resolves({ since: 100 });
        calls = [];
        // The client builds its methods per instance on top of apiCall().
        sinon.stub(WebClient.prototype, 'apiCall').callsFake(async (method, args) => {
            calls.push({ method, ...args });
            return pages[args.cursor || 'first'];
        });
    });

    afterEach(() => sinon.restore());

    it('follows the cursor through all pages and advances since', async () => {
        pages = {
            first: { messages: [{ text: '4' }], 'has_more': true, 'response_metadata': { 'next_cursor': 'c1' } },
            c1: { messages: [{ text: '3' }], 'has_more': true, 'response_metadata': { 'next_cursor': 'c2' } },
            c2: { messages: [{ text: '2 &amp; 1' }], 'has_more': false }
        };

        await NewPrivateChannelMessage.tick(context);

        assert.deepEqual(calls.map(c => c.cursor), [undefined, 'c1', 'c2']);
        assert(calls.every(c => c.method === 'conversations.history' && c.channel === 'G1' && c.oldest === 100));
        assert.deepEqual(context.sendJson.args.map(([m]) => m.text), ['2 & 1', '3', '4']);
        assert(context.saveState.getCall(0).args[0].since > 100);
    });

    it('makes one call when there is a single page', async () => {
        pages = { first: { messages: [{ text: 'only' }], 'has_more': false } };

        await NewPrivateChannelMessage.tick(context);

        assert.equal(calls.length, 1);
        sinon.assert.calledOnce(context.sendJson);
        sinon.assert.calledOnce(context.saveState);
    });
});
