'use strict';
const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../test/utils.js');
const HubSpot = require('../../Hubspot.js');

describe('FindAssociations', () => {

    const component = require('../../crm/FindAssociations/FindAssociations.js');
    let context;
    let hubspotStub;

    beforeEach(() => {

        context = testUtils.createMockContext();
        context.auth = { accessToken: 'token' };
        context.messages = { in: { content: {} } };
        context.properties = {};
        hubspotStub = sinon.stub(HubSpot.prototype, 'call');
    });

    afterEach(() => {

        hubspotStub.restore();
    });

    it('reads one page of associations and maps the IDs to strings', async () => {

        context.messages.in.content = { objectType: '0-1', objectId: '11', toObjectType: '0-2', outputType: 'array' };
        hubspotStub.resolves({ data: {
            results: [
                { toObjectId: 22, associationTypes: [
                    { category: 'HUBSPOT_DEFINED', typeId: 1, label: 'Primary' },
                    { category: 'HUBSPOT_DEFINED', typeId: 279, label: null }
                ] },
                { toObjectId: 33, associationTypes: [{ category: 'HUBSPOT_DEFINED', typeId: 279, label: null }] }
            ],
            paging: { next: { after: 'abc' } }
        } });

        await component.receive(context);

        assert.equal(hubspotStub.callCount, 1);
        assert.deepEqual(hubspotStub.firstCall.args, ['get', 'crm/v4/objects/0-1/11/associations/0-2', { limit: 500 }]);
        assert.deepEqual(context.sendJson.firstCall.args, [{
            result: [
                { toObjectId: '22', associationTypes: [
                    { category: 'HUBSPOT_DEFINED', typeId: 1, label: 'Primary' },
                    { category: 'HUBSPOT_DEFINED', typeId: 279, label: '' }
                ] },
                { toObjectId: '33', associationTypes: [{ category: 'HUBSPOT_DEFINED', typeId: 279, label: '' }] }
            ],
            count: 2
        }, 'out']);
    });

    it('sends the first associated record', async () => {

        context.messages.in.content = { objectType: 'contacts', objectId: 11, toObjectType: 'companies', outputType: 'first' };
        hubspotStub.resolves({ data: { results: [{ toObjectId: 22, associationTypes: [] }] } });

        await component.receive(context);

        assert.equal(hubspotStub.firstCall.args[1], 'crm/v4/objects/contacts/11/associations/companies');
        assert.deepEqual(context.sendJson.firstCall.args, [{ toObjectId: '22', associationTypes: [], index: 0, count: 1 }, 'out']);
    });

    it('sends notFound when the record has no associations of that type', async () => {

        context.messages.in.content = { objectType: '0-2', objectId: '22', toObjectType: '0-3', outputType: 'first' };
        hubspotStub.resolves({ data: { results: [] } });

        await component.receive(context);

        assert.deepEqual(context.sendJson.firstCall.args, [{ objectType: '0-2', objectId: '22', toObjectType: '0-3' }, 'notFound']);
    });

    it('requires the record ID', async () => {

        context.messages.in.content = { objectType: '0-1', toObjectType: '0-2' };
        await assert.rejects(() => component.receive(context), /Record ID is required/);
        assert.equal(hubspotStub.callCount, 0);
    });

    it('generates the output port options without calling the API', async () => {

        context.properties.generateOutputPortOptions = true;
        context.messages.in.content = { outputType: 'first' };

        await component.receive(context);

        assert.equal(hubspotStub.callCount, 0);
        const options = context.sendJson.firstCall.args[0];
        assert(options.some(option => option.value === 'toObjectId'));
        assert(options.some(option => option.value === 'associationTypes'));
    });
});
