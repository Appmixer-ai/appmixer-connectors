'use strict';

const assert = require('assert');
const path = require('path');
const sinon = require('sinon');

// CreateLead and UpdateLead call lib.getSalesforceAPI(). It is stubbed with a fake Connection that
// records the options jsforce receives (jsforce 1.7.1 sends options.headers with create and update).
// Stubbing the method (instead of intercepting require('jsforce')) also works when another test file
// has already loaded lib.js with the real jsforce into the require cache.
const jsforceCalls = [];
const FakeConnection = function() {};
FakeConnection.prototype.sobject = function(type) {
    return {
        create: async (record, options) => {
            jsforceCalls.push({ type, method: 'create', record, options });
            return { id: '00Q000000000001', success: true, errors: [] };
        },
        update: async (record, options) => {
            jsforceCalls.push({ type, method: 'update', record, options });
            return { id: record.Id, success: true, errors: [] };
        },
        retrieve: async (id) => ({ Id: id })
    };
};

const lib = require(path.join(__dirname, '../../crm/lib.js'));
const UpdateObjectRecord = require(path.join(__dirname, '../../crm/UpdateObjectRecord/UpdateObjectRecord.js'));
const CreateObjectRecord = require(path.join(__dirname, '../../crm/CreateObjectRecord/CreateObjectRecord.js'));
const UpdateLead = require(path.join(__dirname, '../../crm/UpdateLead/UpdateLead.js'));
const CreateLead = require(path.join(__dirname, '../../crm/CreateLead/CreateLead.js'));

const createContext = ({ content = {}, properties = {}, port = 'in' } = {}) => ({
    messages: { [port]: { content } },
    properties,
    config: {},
    auth: { accessToken: 'token', userId: 'u1', profileInfo: { email: 'a@b.c' } },
    profileInfo: { instanceUrl: 'https://example.my.salesforce.com' },
    httpRequest: sinon.stub().resolves({ data: { id: '500000000000001', success: true, errors: [], fields: [] } }),
    lock: sinon.stub().resolves({ unlock: () => {} }),
    staticCache: { get: sinon.stub().resolves([]), set: sinon.stub().resolves() },
    sendJson: sinon.stub().resolves(),
    log: sinon.stub().resolves(),
    CancelError: Error
});

const autoAssign = (context) => context.httpRequest.firstCall.args[0].headers['Sforce-Auto-Assign'];

describe('salesforce assignment rules (Sforce-Auto-Assign)', () => {

    let getSalesforceAPIStub;

    before(() => {
        getSalesforceAPIStub = sinon.stub(lib, 'getSalesforceAPI').callsFake(() => new FakeConnection());
    });

    after(() => {
        getSalesforceAPIStub.restore();
    });

    beforeEach(() => {
        jsforceCalls.length = 0;
    });

    describe('UpdateObjectRecord', () => {

        it('does not run assignment rules on a Case update by default (older flows without the input)', async () => {
            const context = createContext({ content: { objectName: 'Case', id: '500A', Status: 'Closed' } });
            await UpdateObjectRecord.receive(context);
            const request = context.httpRequest.firstCall.args[0];
            assert.strictEqual(request.method, 'PATCH');
            assert.strictEqual(request.headers['Sforce-Auto-Assign'], 'FALSE');
            assert.deepStrictEqual(JSON.parse(request.data), { Status: 'Closed' }, 'the toggle is not sent as a field');
        });

        it('runs assignment rules when the toggle is on (today\'s behaviour)', async () => {
            const context = createContext({ content: { objectName: 'Lead', id: '00QA', Rating: 'Hot', runAssignmentRules: true } });
            await UpdateObjectRecord.receive(context);
            assert.strictEqual(autoAssign(context), undefined);
            assert.deepStrictEqual(JSON.parse(context.httpRequest.firstCall.args[0].data), { Rating: 'Hot' });
        });

        it('sends the header with raw JSON input too', async () => {
            const context = createContext({ content: {
                objectName: 'Case', id: '500A', rawJson: true, json: '{"Status":"Closed"}', runAssignmentRules: false
            } });
            await UpdateObjectRecord.receive(context);
            assert.strictEqual(autoAssign(context), 'FALSE');
        });

        it('sends no header for objects without assignment rules', async () => {
            const context = createContext({ content: { objectName: 'Opportunity', id: '006A', Name: 'X' } });
            await UpdateObjectRecord.receive(context);
            assert.strictEqual(autoAssign(context), undefined);
        });

        it('offers the toggle (default off) only for Account, Case and Lead', async () => {
            for (const [objectName, shown] of [['Case', true], ['Lead', true], ['Account', true], ['Contact', false]]) {
                const context = createContext({ properties: { generateInspector: true, objectName, rawJson: true } });
                await UpdateObjectRecord.receive(context);
                const { inputs } = context.sendJson.firstCall.args[0];
                assert.strictEqual(!!inputs.runAssignmentRules, shown, objectName);
                if (shown) {
                    assert.strictEqual(inputs.runAssignmentRules.type, 'toggle');
                    assert.strictEqual(inputs.runAssignmentRules.defaultValue, false);
                }
            }
        });
    });

    describe('CreateObjectRecord', () => {

        it('runs assignment rules on create by default', async () => {
            const context = createContext({ content: { objectName: 'Case', Subject: 'Help' } });
            await CreateObjectRecord.receive(context);
            const request = context.httpRequest.firstCall.args[0];
            assert.strictEqual(request.method, 'POST');
            assert.strictEqual(request.headers['Sforce-Auto-Assign'], undefined);
            assert.deepStrictEqual(JSON.parse(request.data), { Subject: 'Help' });
        });

        it('does not run assignment rules when the toggle is off', async () => {
            const context = createContext({ content: { objectName: 'Case', Subject: 'Help', runAssignmentRules: false } });
            await CreateObjectRecord.receive(context);
            assert.strictEqual(autoAssign(context), 'FALSE');
            assert.deepStrictEqual(JSON.parse(context.httpRequest.firstCall.args[0].data), { Subject: 'Help' });
        });

        it('offers the toggle with default on', async () => {
            const context = createContext({ properties: { generateInspector: true, objectName: 'Lead', rawJson: true } });
            await CreateObjectRecord.receive(context);
            const { inputs } = context.sendJson.firstCall.args[0];
            assert.strictEqual(inputs.runAssignmentRules.defaultValue, true);
        });
    });

    describe('UpdateLead / CreateLead', () => {

        it('UpdateLead does not run assignment rules by default', async () => {
            const context = createContext({ port: 'lead', content: { leadId: '00QA', title: 'CEO' } });
            await UpdateLead.receive(context);
            assert.strictEqual(jsforceCalls[0].method, 'update');
            assert.deepStrictEqual(jsforceCalls[0].options, { headers: { 'Sforce-Auto-Assign': 'FALSE' } });
            assert.strictEqual(jsforceCalls[0].record.runAssignmentRules, undefined);
        });

        it('UpdateLead runs assignment rules when the toggle is on', async () => {
            const context = createContext({ port: 'lead', content: { leadId: '00QA', runAssignmentRules: true } });
            await UpdateLead.receive(context);
            assert.deepStrictEqual(jsforceCalls[0].options, { headers: {} });
        });

        it('CreateLead runs assignment rules by default and skips them when the toggle is off', async () => {
            await CreateLead.receive(createContext({ port: 'lead', content: { lastName: 'L', company: 'C', leadStatus: 'Open' } }));
            await CreateLead.receive(createContext({
                port: 'lead', content: { lastName: 'L', company: 'C', leadStatus: 'Open', runAssignmentRules: false }
            }));
            assert.deepStrictEqual(jsforceCalls.map(call => call.options), [
                { headers: {} },
                { headers: { 'Sforce-Auto-Assign': 'FALSE' } }
            ]);
        });
    });

    describe('assignmentRuleHeaders', () => {

        it('accepts the toggle as a string from a variable', () => {
            assert.deepStrictEqual(lib.assignmentRuleHeaders('case', 'false', true), { 'Sforce-Auto-Assign': 'FALSE' });
            assert.deepStrictEqual(lib.assignmentRuleHeaders('Case', 'true', false), {});
        });
    });
});
