'use strict';

const assert = require('assert');
const Module = require('module');
const path = require('path');
const sinon = require('sinon');

// lib.js requires jsforce at load time; Query does not use it.
/* eslint-disable no-underscore-dangle */
const originalLoad = Module._load;
Module._load = function(request, ...args) {
    if (request === 'jsforce') {
        return { Connection: function() {}, Date: {} };
    }
    return originalLoad.call(this, request, ...args);
};
const Query = require(path.join(__dirname, '../../crm/Query/Query.js'));
Module._load = originalLoad;
/* eslint-enable no-underscore-dangle */

const createContext = ({ query, outputType, properties = {} }) => ({
    messages: { in: { content: { query, outputType } } },
    properties,
    config: {},
    auth: { accessToken: 'token' },
    profileInfo: { instanceUrl: 'https://example.my.salesforce.com' },
    httpRequest: sinon.stub().resolves({ data: { totalSize: 1, done: true, records: [{ Id: '001', Name: 'Acme' }] } }),
    sendJson: sinon.stub().resolves(),
    sendArray: sinon.stub().resolves(),
    log: sinon.stub().resolves()
});

describe('salesforce Query', () => {

    describe('output port options (generateOutputPortOptions)', () => {

        const query = 'SELECT Id, Name, Account.Name, Account.Owner.Email FROM Contact WHERE Name = \'A, B\'';

        it('object: offers the selected fields without calling Salesforce', async () => {
            const context = createContext({ query, outputType: 'object', properties: { generateOutputPortOptions: true } });
            await Query.receive(context);

            assert.strictEqual(context.httpRequest.callCount, 0);
            assert.strictEqual(context.sendJson.callCount, 1);
            const [options, port] = context.sendJson.firstCall.args;
            assert.strictEqual(port, 'out');
            assert.deepStrictEqual(options.map(option => option.value), ['Id', 'Name', 'Account']);
            assert.deepStrictEqual(options[2].schema, {
                type: 'object',
                title: 'Account',
                properties: {
                    Name: { title: 'Account.Name' },
                    Owner: {
                        type: 'object',
                        title: 'Account.Owner',
                        properties: { Email: { title: 'Account.Owner.Email' } }
                    }
                }
            });
        });

        it('array: offers result with the selected fields as items', async () => {
            const context = createContext({ query, outputType: 'array', properties: { generateOutputPortOptions: true } });
            await Query.receive(context);

            assert.strictEqual(context.httpRequest.callCount, 0);
            const [[option]] = context.sendJson.firstCall.args;
            assert.strictEqual(option.value, 'result');
            assert.strictEqual(option.schema.type, 'array');
            assert.deepStrictEqual(Object.keys(option.schema.items.properties), ['Id', 'Name', 'Account']);
        });

        it('file: offers fileId', async () => {
            const context = createContext({ query, outputType: 'file', properties: { generateOutputPortOptions: true } });
            await Query.receive(context);

            assert.deepStrictEqual(context.sendJson.firstCall.args, [[{ label: 'File ID', value: 'fileId' }], 'out']);
        });

        it('object without a query: offers no fields', async () => {
            const context = createContext({ outputType: 'object', properties: { generateOutputPortOptions: true } });
            await Query.receive(context);

            assert.strictEqual(context.httpRequest.callCount, 0);
            assert.deepStrictEqual(context.sendJson.firstCall.args, [[], 'out']);
        });
    });

    describe('parseSelectFields', () => {

        it('reads aliases, unaliased aggregates, field-named functions and subqueries', () => {
            assert.deepStrictEqual(
                Query.parseSelectFields('select LeadSource, COUNT(Name) cnt, MAX(Amount), toLabel(StageName) '
                    + 'from Opportunity group by LeadSource, StageName'),
                ['LeadSource', 'cnt', 'expr0', 'StageName']
            );
            assert.deepStrictEqual(
                Query.parseSelectFields('SELECT Id, (SELECT LastName FROM Contacts) FROM Account'),
                ['Id', 'Contacts']
            );
        });

        it('skips FIELDS() and what is not a field path', () => {
            assert.deepStrictEqual(Query.parseSelectFields('SELECT FIELDS(STANDARD) FROM Account LIMIT 1'), []);
            assert.deepStrictEqual(Query.parseSelectFields('SELECT Id, {{{abc}}} FROM Account'), ['Id']);
            assert.deepStrictEqual(Query.parseSelectFields('{{{abc}}}'), []);
        });
    });

    it('runs the query when no output port options are requested', async () => {
        const context = createContext({ query: 'SELECT Id, Name FROM Account', outputType: 'array' });
        await Query.receive(context);

        assert.strictEqual(context.httpRequest.callCount, 1);
        assert.match(context.httpRequest.firstCall.args[0].url, /\/query\?q=SELECT\+Id%2C\+Name\+FROM\+Account$/);
        assert.deepStrictEqual(context.sendJson.firstCall.args, [{ result: [{ Id: '001', Name: 'Acme' }] }, 'out']);
    });
});
