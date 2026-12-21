'use strict';

const assert = require('assert');
const sinon = require('sinon');
const { createMockContext } = require('../../../../../test/utils.js');

const component = require('../../accounting/FindInvoices/FindInvoices');

const contextFor = (content, client, properties = {}) => {
    const context = createMockContext();
    context.auth = { accessToken: 'token' };
    context.properties = properties;
    context.messages = { in: { content } };
    context.httpRequest.create = sinon.stub().returns(client);
    return context;
};

const invoice = { InvoiceID: 'inv-1', Type: 'ACCREC', Status: 'AUTHORISED', LineItems: [{ AccountCode: '200' }] };

describe('appmixer.xero.accounting.FindInvoices', () => {

    it('requests one page, with line items, and no filter', async () => {
        const client = sinon.stub().resolves({ data: { Invoices: [invoice] } });
        const context = contextFor({ tenantId: 'tenant-1', outputType: 'items' }, client);

        await component.receive(context);

        assert.strictEqual(client.callCount, 1);
        const request = client.firstCall.args[0];
        assert.strictEqual(request.method, 'GET');
        assert.strictEqual(request.url, '/api.xro/2.0/Invoices');
        assert.deepStrictEqual(request.params, { page: 1, pageSize: 100, order: 'UpdatedDateUTC DESC' });
        assert.deepStrictEqual(request.headers, {});
        assert.deepStrictEqual(context.sendJson.firstCall.args, [{ items: [invoice] }, 'out']);
    });

    it('sends each filter in the form that Xero expects', async () => {
        const client = sinon.stub().resolves({ data: { Invoices: [invoice] } });
        const context = contextFor({
            tenantId: 'tenant-1',
            Type: 'ACCPAY',
            Status: 'PAID',
            ContactID: 'contact-1',
            Reference: 'JOB-42',
            DateFrom: '2026-01-01',
            DateTo: '2026-01-31',
            ModifiedAfter: '2026-02-01T09:00:00.000Z',
            outputType: 'items'
        }, client);

        await component.receive(context);

        const request = client.firstCall.args[0];
        assert.strictEqual(request.params.where,
            'Type=="ACCPAY" AND Reference=="JOB-42" AND Date>=DateTime(2026, 01, 01) AND Date<=DateTime(2026, 01, 31)');
        assert.strictEqual(request.params.Statuses, 'PAID');
        assert.strictEqual(request.params.ContactIDs, 'contact-1');
        assert.deepStrictEqual(request.headers, { 'If-Modified-Since': '2026-02-01T09:00:00.000Z' });
    });

    it('sends to notFound when no invoice matches', async () => {
        const client = sinon.stub().resolves({ data: { Invoices: [] } });
        const context = contextFor({ tenantId: 'tenant-1', Reference: 'NOPE' }, client);

        await component.receive(context);

        assert.deepStrictEqual(context.sendJson.firstCall.args, [{}, 'notFound']);
    });

    it('rejects input that it cannot send to Xero', async () => {
        const client = sinon.stub();
        const rejects = (content, message) => assert.rejects(
            component.receive(contextFor(content, client)), { name: 'CancelError', message });

        await rejects({}, 'Tenant ID is required.');
        await rejects({ tenantId: 't', Reference: 'a"b' }, 'Reference must not contain a double quote (").');
        assert.strictEqual(client.callCount, 0);
    });

    it('builds the output port options without a tenant', async () => {
        const context = contextFor({ outputType: 'item' }, sinon.stub(), { generateOutputPortOptions: true });

        await component.receive(context);

        const [options, port] = context.sendJson.firstCall.args;
        assert.strictEqual(port, 'out');
        assert.ok(options.some(option => option.value === 'LineItems'));
    });
});
