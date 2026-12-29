const assert = require('assert');
const testUtils = require('../../../../../test/utils.js');

const lib = require('../../lib');
const FindInvoices = require('../../accounting/FindInvoices/FindInvoices');
const FindItems = require('../../accounting/FindItems/FindItems');
const CreatePayment = require('../../accounting/CreatePayment/CreatePayment');
const CreateEstimate = require('../../accounting/CreateEstimate/CreateEstimate');
const CreateSalesReceipt = require('../../accounting/CreateSalesReceipt/CreateSalesReceipt');
const GetInvoice = require('../../accounting/GetInvoice/GetInvoice');
const VoidInvoice = require('../../accounting/VoidInvoice/VoidInvoice');
const NewPayment = require('../../accounting/NewPayment/NewPayment');

describe('QuickBooks sales components', function() {

    let context;

    beforeEach(function() {
        context = {
            ...testUtils.createMockContext(),
            profileInfo: { companyId: '9130' },
            auth: { accessToken: 'token' },
            messages: { in: { content: {} } }
        };
    });

    const query = call => decodeURIComponent(call.args[0].url.split('query=')[1]);

    describe('lib.quoteQueryValue', function() {

        it('escapes single quotes and backslashes', function() {
            assert.strictEqual(lib.quoteQueryValue("O'Brien"), "'O\\'Brien'");
            assert.strictEqual(lib.quoteQueryValue('a\\b'), "'a\\\\b'");
        });
    });

    describe('lib.buildSalesLines', function() {

        it('computes the amount from quantity and unit price and sets ItemRef', function() {
            const lineItems = { AND: [{ itemId: '1', quantity: 2, unitPrice: 25, description: 'Hosting' }] };
            const lines = lib.buildSalesLines(context, lineItems);
            assert.deepStrictEqual(lines, [{
                DetailType: 'SalesItemLineDetail',
                Amount: 50,
                Description: 'Hosting',
                SalesItemLineDetail: { ItemRef: { value: '1' }, Qty: 2, UnitPrice: 25 }
            }]);
        });

        it('prefers Line Items JSON', function() {
            const json = '[{"DetailType":"DiscountLineDetail","Amount":5}]';
            const lines = lib.buildSalesLines(context, { AND: [{ amount: 1 }] }, json);
            assert.deepStrictEqual(lines, [{ DetailType: 'DiscountLineDetail', Amount: 5 }]);
        });

        it('rejects a line without amount, and no lines at all', function() {
            assert.throws(
                () => lib.buildSalesLines(context, { AND: [{ quantity: 2 }] }),
                /Line item 1: Amount is required/
            );
            assert.throws(() => lib.buildSalesLines(context, { AND: [{}] }), /Line Items are required/);
            assert.throws(() => lib.buildSalesLines(context, undefined, '{oops'), /Invalid JSON/);
        });
    });

    describe('FindInvoices', function() {

        it('builds an overdue query for a customer with escaped values and dates', function() {
            const q = FindInvoices.buildQuery(context, {
                customerId: "5'1", status: 'overdue', txnDateFrom: '2026-01-01T10:00:00.000Z', dueDateTo: '2026-12-31'
            }, '2026-12-02');
            assert.strictEqual(q, "SELECT * FROM Invoice WHERE CustomerRef = '5\\'1' AND Balance > '0' AND DueDate < '2026-12-02'"
                + " AND TxnDate >= '2026-01-01' AND DueDate <= '2026-12-31' ORDER BY TxnDate DESC MAXRESULTS 1000");
        });

        it('builds open and closed queries without other filters', function() {
            assert.match(FindInvoices.buildQuery(context, { status: 'open' }), /WHERE Balance > '0' ORDER BY/);
            assert.match(FindInvoices.buildQuery(context, { status: 'closed', docNumber: '1037' }), /WHERE DocNumber = '1037' AND Balance = '0'/);
            assert.strictEqual(FindInvoices.buildQuery(context, {}), 'SELECT * FROM Invoice ORDER BY TxnDate DESC MAXRESULTS 1000');
        });

        it('rejects an invalid date', function() {
            assert.throws(() => FindInvoices.buildQuery(context, { txnDateFrom: 'yesterday' }), /Invoice Date From must be a date/);
        });

        it('sends notFound with the query when nothing matches', async function() {
            context.messages.in.content = { status: 'open', outputType: 'array' };
            context.httpRequest.resolves({ data: { QueryResponse: {} } });
            await FindInvoices.receive(context);
            assert.strictEqual(context.sendJson.firstCall.args[1], 'notFound');
            assert.match(query(context.httpRequest.firstCall), /Balance > '0'/);
        });

        it('sends the first invoice with index and count', async function() {
            context.messages.in.content = { outputType: 'first' };
            context.httpRequest.resolves({ data: { QueryResponse: { Invoice: [{ Id: '1' }, { Id: '2' }] } } });
            await FindInvoices.receive(context);
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{ Id: '1', index: 0, count: 2 }, 'out']);
        });
    });

    describe('FindItems', function() {

        it('builds a query by name, sku, type and active status', function() {
            assert.strictEqual(
                FindItems.buildQuery(context, { name: ' Web ', sku: 'HOST-M', type: 'Service', active: 'all' }),
                "SELECT * FROM Item WHERE Name LIKE '%Web%' AND Sku = 'HOST-M' AND Type = 'Service' AND Active IN (true, false)"
                + ' ORDER BY Name MAXRESULTS 1000'
            );
            assert.strictEqual(FindItems.buildQuery(context, { active: 'inactive' }),
                'SELECT * FROM Item WHERE Active = false ORDER BY Name MAXRESULTS 1000');
            assert.strictEqual(FindItems.buildQuery(context, {}), 'SELECT * FROM Item ORDER BY Name MAXRESULTS 1000');
        });

        it('rejects an unknown type', function() {
            assert.throws(() => FindItems.buildQuery(context, { type: "Service' OR Name = 'x" }), /Type must be one of/);
        });
    });

    describe('CreatePayment', function() {

        it('links the payment to invoices and sends only the set fields', async function() {
            context.messages.in.content = {
                customerId: '58',
                totalAmount: '75.5',
                invoices: { AND: [{ invoiceId: '145', amount: 50 }, { invoiceId: '146', amount: '25.5' }] },
                txnDate: '2026-11-21',
                paymentRefNum: 'ch_1',
                depositToAccountId: '4'
            };
            context.httpRequest.resolves({ data: { Payment: { Id: '152' } } });
            await CreatePayment.receive(context);
            const request = context.httpRequest.firstCall.args[0];
            assert.strictEqual(request.method, 'POST');
            assert.match(request.url, /\/v3\/company\/9130\/payment\?minorversion=75$/);
            assert.deepStrictEqual(request.data, {
                CustomerRef: { value: '58' },
                TotalAmt: 75.5,
                Line: [
                    { Amount: 50, LinkedTxn: [{ TxnId: '145', TxnType: 'Invoice' }] },
                    { Amount: 25.5, LinkedTxn: [{ TxnId: '146', TxnType: 'Invoice' }] }
                ],
                TxnDate: '2026-11-21',
                PaymentRefNum: 'ch_1',
                DepositToAccountRef: { value: '4' }
            });
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{ Id: '152' }, 'out']);
        });

        it('requires the customer, the total and an amount per invoice', async function() {
            await assert.rejects(CreatePayment.receive(context), /Customer ID is required/);
            context.messages.in.content = { customerId: '58' };
            await assert.rejects(CreatePayment.receive(context), /Total Amount is required/);
            context.messages.in.content = { customerId: '58', totalAmount: 10, invoices: { AND: [{ invoiceId: '1' }] } };
            await assert.rejects(CreatePayment.receive(context), /row 1: Amount is required/);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });
    });

    describe('CreateEstimate and CreateSalesReceipt', function() {

        it('creates an estimate', async function() {
            context.messages.in.content = {
                customerId: '58',
                lineItems: { AND: [{ itemId: '1', amount: 50 }] },
                expirationDate: '2026-12-20',
                txnStatus: 'Pending',
                billEmail: 'a@b.co'
            };
            context.httpRequest.resolves({ data: { Estimate: { Id: '161' } } });
            await CreateEstimate.receive(context);
            const request = context.httpRequest.firstCall.args[0];
            assert.match(request.url, /\/estimate\?minorversion=75$/);
            assert.deepStrictEqual(request.data, {
                Line: [{ DetailType: 'SalesItemLineDetail', Amount: 50, SalesItemLineDetail: { ItemRef: { value: '1' } } }],
                CustomerRef: { value: '58' },
                ExpirationDate: '2026-12-20',
                TxnStatus: 'Pending',
                BillEmail: { Address: 'a@b.co' }
            });
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{ Id: '161' }, 'out']);
        });

        it('requires the estimate customer', async function() {
            context.messages.in.content = { lineItems: { AND: [{ amount: 1 }] } };
            await assert.rejects(CreateEstimate.receive(context), /Customer ID is required/);
        });

        it('creates a sales receipt without a customer', async function() {
            context.messages.in.content = {
                lineItems: { AND: [{ amount: 30 }] },
                paymentMethodId: '2',
                paymentRefNum: 'ORD-1'
            };
            context.httpRequest.resolves({ data: { SalesReceipt: { Id: '174' } } });
            await CreateSalesReceipt.receive(context);
            const request = context.httpRequest.firstCall.args[0];
            assert.match(request.url, /\/salesreceipt\?minorversion=75$/);
            assert.deepStrictEqual(request.data, {
                Line: [{ DetailType: 'SalesItemLineDetail', Amount: 30, SalesItemLineDetail: {} }],
                PaymentMethodRef: { value: '2' },
                PaymentRefNum: 'ORD-1'
            });
        });
    });

    describe('GetInvoice', function() {

        it('reads the invoice by id', async function() {
            context.messages.in.content = { invoiceId: '145' };
            context.httpRequest.resolves({ data: { Invoice: { Id: '145', Balance: 50 } } });
            await GetInvoice.receive(context);
            assert.match(context.httpRequest.firstCall.args[0].url, /\/invoice\/145\?minorversion=75$/);
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{ Id: '145', Balance: 50 }, 'out']);
        });

        it('requires the invoice id', async function() {
            await assert.rejects(GetInvoice.receive(context), /Invoice ID is required/);
        });
    });

    describe('VoidInvoice', function() {

        it('reads the SyncToken and voids the invoice', async function() {
            context.messages.in.content = { invoiceId: '145' };
            context.httpRequest.onFirstCall().resolves({ data: { Invoice: { Id: '145', SyncToken: '3' } } });
            context.httpRequest.onSecondCall().resolves({ data: { Invoice: { Id: '145', Balance: 0 } } });
            await VoidInvoice.receive(context);
            const voidRequest = context.httpRequest.secondCall.args[0];
            assert.strictEqual(voidRequest.method, 'POST');
            assert.match(voidRequest.url, /\/invoice\?operation=void&minorversion=75$/);
            assert.deepStrictEqual(voidRequest.data, { Id: '145', SyncToken: '3' });
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{ Id: '145', Balance: 0 }, 'out']);
        });

        it('retries once with a fresh SyncToken on a stale object error', async function() {
            context.messages.in.content = { invoiceId: '145' };
            const stale = { response: { data: { Fault: { Error: [{ code: '5010' }] } } } };
            context.httpRequest.onCall(0).resolves({ data: { Invoice: { Id: '145', SyncToken: '3' } } });
            context.httpRequest.onCall(1).rejects(stale);
            context.httpRequest.onCall(2).resolves({ data: { Invoice: { Id: '145', SyncToken: '4' } } });
            context.httpRequest.onCall(3).resolves({ data: { Invoice: { Id: '145', Balance: 0 } } });
            await VoidInvoice.receive(context);
            assert.deepStrictEqual(context.httpRequest.getCall(3).args[0].data, { Id: '145', SyncToken: '4' });
        });
    });

    describe('NewPayment', function() {

        it('registers a Payment.Create listener for the realm', async function() {
            await NewPayment.start(context);
            assert.strictEqual(context.addListener.firstCall.args[0], 'Payment.Create');
            assert.strictEqual(context.addListener.firstCall.args[1].realmId, '9130');
        });

        it('emits the payments of the webhook ids', async function() {
            context.messages.webhook = { content: { data: ['152'] } };
            context.httpRequest.resolves({ data: { QueryResponse: { Payment: [{ Id: '152' }] } } });
            await NewPayment.receive(context);
            assert.match(query(context.httpRequest.firstCall), /select \* from Payment where Id in \('152'\)/);
            assert.deepStrictEqual(context.sendArray.firstCall.args, [[{ Id: '152' }], 'out']);
        });
    });
});
