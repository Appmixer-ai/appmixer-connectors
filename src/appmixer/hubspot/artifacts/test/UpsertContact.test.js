const assert = require('assert');
const sinon = require('sinon');
const testUtils = require('../../../../../test/utils.js');
const HubSpot = require('../../Hubspot.js');

describe('UpsertContact', () => {

    const UpsertContact = require('../../crm/UpsertContact/UpsertContact.js');
    let context;
    let hubspotStub;

    beforeEach(() => {

        context = testUtils.createMockContext();
        context.messages = { in: { content: {} } };
        hubspotStub = sinon.stub(HubSpot.prototype, 'call');
    });

    afterEach(() => {

        hubspotStub.restore();
    });

    const upsertResult = (isNew, properties) => ({
        data: {
            status: 'COMPLETE',
            results: [{
                id: '38533722672',
                new: isNew,
                properties: { hs_object_id: '38533722672', ...properties },
                createdAt: '2026-07-24T12:00:00.000Z',
                updatedAt: '2026-07-24T12:05:00.000Z',
                archived: false
            }]
        }
    });

    it('upserts by email with standard and custom properties, skipping empty ones', async () => {

        context.messages.in.content = {
            email: 'jane.doe@example.com',
            firstname: 'Jane',
            lastname: '',
            phone: undefined,
            company: 'Acme Inc.',
            additionalProperties: {
                AND: [
                    { name: 'jointjs__trial_token', value: 'tok-123' },
                    { name: 'jointjs_trial_package_link', value: 'https://example.com/pkg' },
                    { name: 'left_empty', value: '' }
                ]
            }
        };
        hubspotStub.resolves(upsertResult(true, { firstname: 'Jane' }));

        await UpsertContact.receive(context);

        assert.equal(hubspotStub.callCount, 1);
        const [method, path, body] = hubspotStub.getCall(0).args;
        assert.equal(method, 'post');
        assert.equal(path, 'crm/v3/objects/contacts/batch/upsert');
        assert.deepEqual(body, {
            inputs: [{
                id: 'jane.doe@example.com',
                idProperty: 'email',
                properties: {
                    firstname: 'Jane',
                    company: 'Acme Inc.',
                    jointjs__trial_token: 'tok-123',
                    jointjs_trial_package_link: 'https://example.com/pkg'
                }
            }]
        });

        assert.equal(context.sendJson.callCount, 1);
        const [output, port] = context.sendJson.getCall(0).args;
        assert.equal(port, 'out');
        assert.equal(output.id, '38533722672');
        assert.equal(output.created, true);
        assert.equal(output.properties.firstname, 'Jane');
    });

    it('reports created=false when HubSpot updated an existing contact', async () => {

        context.messages.in.content = { email: 'jane.doe@example.com', lastname: 'Smith' };
        hubspotStub.resolves(upsertResult(false, { lastname: 'Smith' }));

        await UpsertContact.receive(context);

        const [output] = context.sendJson.getCall(0).args;
        assert.equal(output.created, false);
        assert.equal(output.properties.lastname, 'Smith');
    });

    it('throws when HubSpot returns no result', async () => {

        context.messages.in.content = { email: 'not-an-email' };
        hubspotStub.resolves({ data: { status: 'COMPLETE', results: [], errors: [{ message: 'Property values were not valid' }] } });

        await assert.rejects(UpsertContact.receive(context), /Property values were not valid/);
        assert.equal(context.sendJson.callCount, 0);
    });

    it('requires email', async () => {

        context.messages.in.content = { firstname: 'Jane' };

        await assert.rejects(UpsertContact.receive(context), /Email is required/);
        assert.equal(hubspotStub.callCount, 0);
    });
});
