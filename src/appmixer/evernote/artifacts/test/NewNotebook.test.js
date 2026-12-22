const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../test/utils.js');
const commons = require('../../evernote-commons');
const NewNotebook = require('../../list/NewNotebook/NewNotebook');

describe('evernote NewNotebook', () => {

    let context;
    let notebooks;

    beforeEach(() => {
        context = testUtils.createMockContext();
        context.state = {};
        context.saveState = sinon.stub().callsFake(async state => { context.state = state; });
        notebooks = [{ guid: 'a', name: 'A' }];
        sinon.stub(commons, 'getEvernoteAPI').returns({
            getNoteStore: () => ({ listNotebooks: async () => notebooks })
        });
    });

    afterEach(() => sinon.restore());

    it('stores a baseline on the first tick and emits only new notebooks later', async () => {
        await NewNotebook.tick(context);
        sinon.assert.notCalled(context.sendJson);
        assert.deepEqual(context.state, { known: ['a'] });

        const added = { guid: 'b', name: 'B' };
        notebooks = [...notebooks, added];
        await NewNotebook.tick(context);
        sinon.assert.calledOnceWithExactly(context.sendJson, added, 'notebook');
        assert.deepEqual(context.state, { known: ['a', 'b'] });

        await NewNotebook.tick(context);
        sinon.assert.calledOnce(context.sendJson);
    });
});
