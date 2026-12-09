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

const componentJson = require(path.join(__dirname, '../../crm/Query/component.json'));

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

        const optionsFor = async (outputType) => {
            const context = createContext({ outputType, properties: { generateOutputPortOptions: true } });
            await Query.receive(context);
            assert.strictEqual(context.httpRequest.callCount, 0, 'no Salesforce call');
            assert.strictEqual(context.sendJson.callCount, 1);
            const [options, port] = context.sendJson.firstCall.args;
            assert.strictEqual(port, 'out');
            return options;
        };

        it('array: offers result as an array of records', async () => {
            assert.deepStrictEqual(await optionsFor('array'), [{
                label: 'Result',
                value: 'result',
                schema: { type: 'array', items: { type: 'object' } }
            }]);
        });

        it('file: offers fileId', async () => {
            assert.deepStrictEqual(await optionsFor('file'), [{ label: 'File ID', value: 'fileId' }]);
        });

        it('object: offers no fields (the record is Raw Output)', async () => {
            assert.deepStrictEqual(await optionsFor('object'), []);
        });

        it('the port source maps only the Output Type, so a query with a variable does not skip it', () => {
            const out = componentJson.outPorts.find(port => port.name === 'out');
            assert.match(out.source.url, /[?&]ignoreAuth=true(&|$)/);
            assert.deepStrictEqual(out.source.data.properties, { generateOutputPortOptions: true });
            assert.deepStrictEqual(out.source.data.messages, { 'in/outputType': 'inputs/in/outputType' });
        });
    });

    it('is an action: not flagged as a trigger or webhook, so the designer draws its in port', () => {
        assert.strictEqual(componentJson.trigger, undefined);
        assert.strictEqual(componentJson.webhook, undefined);
        assert.deepStrictEqual(componentJson.inPorts.map(port => port.name), ['in']);
    });

    it('runs the query when no output port options are requested', async () => {
        const context = createContext({ query: 'SELECT Id, Name FROM Account', outputType: 'array' });
        await Query.receive(context);

        assert.strictEqual(context.httpRequest.callCount, 1);
        assert.match(context.httpRequest.firstCall.args[0].url, /\/query\?q=SELECT\+Id%2C\+Name\+FROM\+Account$/);
        assert.deepStrictEqual(context.sendJson.firstCall.args, [{ result: [{ Id: '001', Name: 'Acme' }] }, 'out']);
    });
});
