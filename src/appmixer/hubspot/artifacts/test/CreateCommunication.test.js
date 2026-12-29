'use strict';
const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../test/utils.js');
const HubSpot = require('../../Hubspot.js');

describe('CreateCommunication', () => {

    const component = require('../../engagements/CreateCommunication/CreateCommunication.js');
    let context;
    let hubspotStub;

    beforeEach(() => {

        context = testUtils.createMockContext();
        context.auth = { accessToken: 'token' };
        context.messages = { in: { content: {} } };
        hubspotStub = sinon.stub(HubSpot.prototype, 'call');
    });

    afterEach(() => {

        hubspotStub.restore();
    });

    it('logs a message from the CRM and associates it with the record', async () => {

        context.messages.in.content = {
            channelType: 'SMS',
            body: 'Texted Linda',
            associationTypeId: '87',
            objectId: '9001',
            hsTimestamp: '2026-11-12T15:48:22Z',
            hubspotOwnerId: '1234567'
        };
        const response = { id: '120', properties: { hs_communication_channel_type: 'SMS' }, archived: false };
        hubspotStub.resolves({ data: response });

        await component.receive(context);

        const [method, path, payload] = hubspotStub.firstCall.args;
        assert.equal(method, 'post');
        assert.equal(path, 'crm/v3/objects/communications');
        assert.deepEqual(payload, {
            properties: {
                hs_communication_channel_type: 'SMS',
                hs_communication_logged_from: 'CRM',
                hs_communication_body: 'Texted Linda',
                hs_timestamp: '2026-11-12T15:48:22Z',
                hubspot_owner_id: '1234567'
            },
            associations: [{
                to: { id: '9001' },
                types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 87 }]
            }]
        });
        assert.deepEqual(context.sendJson.firstCall.args, [response, 'out']);
    });

    it('defaults the timestamp to now, the association to a contact and omits empty fields', async () => {

        context.messages.in.content = { channelType: 'WHATS_APP', objectId: '55' };
        hubspotStub.resolves({ data: { id: '1' } });

        await component.receive(context);

        const payload = hubspotStub.firstCall.args[2];
        assert.deepEqual(Object.keys(payload.properties).sort(),
            ['hs_communication_channel_type', 'hs_communication_logged_from', 'hs_timestamp']);
        assert.ok(!isNaN(Date.parse(payload.properties.hs_timestamp)));
        assert.equal(payload.associations[0].types[0].associationTypeId, 81);
    });

    it('creates the message without associations when no object ID is given', async () => {

        context.messages.in.content = { channelType: 'LINKEDIN_MESSAGE', body: 'Hi' };
        hubspotStub.resolves({ data: { id: '2' } });

        await component.receive(context);

        assert.equal(hubspotStub.firstCall.args[2].associations, undefined);
    });

    it('rejects a missing or unknown channel without calling HubSpot', async () => {

        context.messages.in.content = { body: 'Hi' };
        await assert.rejects(component.receive(context), { message: 'Channel is required!' });
        context.messages.in.content = { channelType: 'EMAIL' };
        await assert.rejects(component.receive(context), /Channel must be one of/);
        assert.equal(hubspotStub.callCount, 0);
    });
});
