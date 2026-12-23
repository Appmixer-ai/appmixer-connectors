const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../test/utils.js');
const commons = require('../../asana-commons');
const DeleteProject = require('../../projects/DeleteProject/DeleteProject');

describe('asana DeleteProject', () => {

    let context;
    let deleteStub;

    beforeEach(() => {
        context = testUtils.createMockContext();
        context.messages = { in: { content: { workspace: 'w1', project: 'p1' } } };
        deleteStub = sinon.stub().resolves({});
        sinon.stub(commons, 'getAsanaAPI').returns({ projects: { delete: deleteStub } });
    });

    afterEach(() => sinon.restore());

    it('deletes the project and returns its gid', async () => {
        await DeleteProject.receive(context);

        sinon.assert.calledOnceWithExactly(deleteStub, 'p1');
        sinon.assert.calledOnceWithExactly(context.sendJson, { gid: 'p1' }, 'deleted');
    });

    for (const field of ['workspace', 'project']) {
        it(`throws CancelError when ${field} is missing`, async () => {
            delete context.messages.in.content[field];

            await assert.rejects(DeleteProject.receive(context), context.CancelError);
            sinon.assert.notCalled(deleteStub);
        });
    }
});
