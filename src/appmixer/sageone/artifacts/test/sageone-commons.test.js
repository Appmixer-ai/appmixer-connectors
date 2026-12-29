const assert = require('assert');
const sinon = require('sinon');
const request = require('request-promise');
const commons = require('../../sageone-commons');

describe('sageone-commons getItems', () => {

    let getStub;
    let args;

    beforeEach(() => {
        getStub = sinon.stub(request, 'get');
        args = {
            url: 'https://api.sageone.com/core/v3/items',
            token: 'token',
            clientSigningSecret: 'secret',
            userAgent: 'Appmixer',
            parameters: { $startIndex: 0, $itemsPerPage: 2 }
        };
    });

    afterEach(() => sinon.restore());

    it('aggregates all pages', async () => {
        getStub.onCall(0).resolves(JSON.stringify({ $totalResults: 3, $resources: [1, 2] }));
        getStub.onCall(1).resolves(JSON.stringify({ $totalResults: 3, $resources: [3] }));

        assert.deepEqual(await commons.getItems(args), [1, 2, 3]);
        assert.equal(getStub.callCount, 2);
    });

    it('reports the parse error and the response when the body is not JSON', async () => {
        getStub.resolves('<html>Bad gateway</html>');

        await assert.rejects(commons.getItems(args), /Invalid JSON in the Sage One response: .*<html>Bad gateway/);
    });
});
