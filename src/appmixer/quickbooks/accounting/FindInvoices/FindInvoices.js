'use strict';

const { makeRequest } = require('../../commons');
const lib = require('../../lib');

// The output contract of ONE invoice — the same shape as Get Invoice's output.
// Declared above module.exports (see 07-component-types.md, ITEM_SCHEMA).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['Id', 'SyncToken', 'TxnDate', 'TotalAmt', 'Balance', 'CustomerRef', 'Line'],
    properties: {
        Id: { type: 'string', title: 'Invoice ID', example: '145' },
        SyncToken: { type: 'string', title: 'Sync Token', example: '0' },
        DocNumber: { type: 'string', title: 'Doc Number', example: '1037' },
        TxnDate: { type: 'string', title: 'Transaction Date', example: '2026-11-20' },
        DueDate: { type: 'string', title: 'Due Date', example: '2026-12-20' },
        TotalAmt: { type: 'number', title: 'Total Amount', example: 50 },
        Balance: { type: 'number', title: 'Balance', example: 50 },
        CustomerRef: {
            type: 'object',
            title: 'Customer',
            required: ['value'],
            properties: {
                value: { type: 'string', title: 'Customer.ID', example: '58' },
                name: { type: 'string', title: 'Customer.Name', example: 'Acme Corp' }
            }
        },
        CurrencyRef: {
            type: 'object',
            title: 'Currency',
            required: ['value'],
            properties: {
                value: { type: 'string', title: 'Currency.ID', example: 'USD' },
                name: { type: 'string', title: 'Currency.Name', example: 'United States Dollar' }
            }
        },
        BillEmail: {
            type: 'object',
            title: 'Bill Email',
            properties: {
                Address: { type: 'string', title: 'Bill Email.Address', example: 'billing@acme-corp.com' }
            }
        },
        CustomerMemo: {
            type: 'object',
            title: 'Customer Memo',
            properties: {
                value: { type: 'string', title: 'Customer Memo.Text', example: 'Thank you for your business!' }
            }
        },
        PrivateNote: { type: 'string', title: 'Private Note', example: 'Order #10045' },
        EmailStatus: { type: 'string', title: 'Email Status', example: 'NotSet' },
        PrintStatus: { type: 'string', title: 'Print Status', example: 'NeedToPrint' },
        Line: {
            type: 'array',
            title: 'Line Items',
            items: { type: 'object' },
            example: [
                {
                    Id: '1',
                    LineNum: 1,
                    Description: 'Website hosting (monthly)',
                    Amount: 50,
                    DetailType: 'SalesItemLineDetail',
                    SalesItemLineDetail: {
                        ItemRef: { value: '1', name: 'Services' },
                        Qty: 2,
                        UnitPrice: 25,
                        TaxCodeRef: { value: 'NON' }
                    }
                },
                {
                    Amount: 50,
                    DetailType: 'SubTotalLineDetail',
                    SubTotalLineDetail: {}
                }
            ]
        },
        ShipDate: { type: 'string', title: 'Ship Date', example: '2026-11-22' },
        TrackingNum: { type: 'string', title: 'Tracking Number', example: '1Z999AA10123456784' },
        Deposit: { type: 'number', title: 'Deposit', example: 0 },
        ExchangeRate: { type: 'number', title: 'Exchange Rate', example: 1 },
        ApplyTaxAfterDiscount: { type: 'boolean', title: 'Apply Tax After Discount', example: false },
        GlobalTaxCalculation: { type: 'string', title: 'Global Tax Calculation', example: 'TaxExcluded' },
        BillAddr: {
            type: 'object',
            title: 'Billing Address',
            properties: {
                Id: { type: 'string', title: 'Billing Address.ID', example: '102' },
                Line1: { type: 'string', title: 'Billing Address.Line 1', example: '123 Main Street' },
                Line2: { type: 'string', title: 'Billing Address.Line 2', example: 'Suite 400' },
                City: { type: 'string', title: 'Billing Address.City', example: 'Mountain View' },
                CountrySubDivisionCode: { type: 'string', title: 'Billing Address.State', example: 'CA' },
                PostalCode: { type: 'string', title: 'Billing Address.Postal Code', example: '94043' },
                Country: { type: 'string', title: 'Billing Address.Country', example: 'USA' }
            }
        },
        ShipAddr: {
            type: 'object',
            title: 'Shipping Address',
            properties: {
                Id: { type: 'string', title: 'Shipping Address.ID', example: '102' },
                Line1: { type: 'string', title: 'Shipping Address.Line 1', example: '123 Main Street' },
                Line2: { type: 'string', title: 'Shipping Address.Line 2', example: 'Suite 400' },
                City: { type: 'string', title: 'Shipping Address.City', example: 'Mountain View' },
                CountrySubDivisionCode: { type: 'string', title: 'Shipping Address.State', example: 'CA' },
                PostalCode: { type: 'string', title: 'Shipping Address.Postal Code', example: '94043' },
                Country: { type: 'string', title: 'Shipping Address.Country', example: 'USA' }
            }
        },
        LinkedTxn: {
            type: 'array',
            title: 'Linked Transactions',
            items: { type: 'object' },
            example: [
                { TxnId: '152', TxnType: 'Payment' }
            ]
        },
        MetaData: {
            type: 'object',
            title: 'Metadata',
            required: ['CreateTime', 'LastUpdatedTime'],
            properties: {
                CreateTime: { type: 'string', title: 'Metadata.Create Time', example: '2026-11-20T09:14:32-08:00' },
                LastUpdatedTime: { type: 'string', title: 'Metadata.Last Updated Time', example: '2026-11-20T09:14:32-08:00' }
            }
        }
    }
};

/**
 * Builds the invoice query from the inputs.
 * @see https://developer.intuit.com/app/developer/qbo/docs/learn/explore-the-quickbooks-online-api/data-queries
 * @returns {string}
 */
function buildQuery(context, inputs, today = new Date().toISOString().slice(0, 10)) {

    const { customerId, docNumber, status, txnDateFrom, txnDateTo, dueDateFrom, dueDateTo } = inputs;
    const { quoteQueryValue: quote, toQueryDate, isSet } = lib;
    const conditions = [];

    if (isSet(customerId)) conditions.push(`CustomerRef = ${quote(customerId)}`);
    if (isSet(docNumber)) conditions.push(`DocNumber = ${quote(docNumber)}`);

    if (status === 'open') {
        conditions.push("Balance > '0'");
    } else if (status === 'overdue') {
        conditions.push("Balance > '0'", `DueDate < ${quote(today)}`);
    } else if (status === 'closed') {
        conditions.push("Balance = '0'");
    } else if (isSet(status)) {
        throw new context.CancelError(`Unsupported status ${status}.`);
    }

    const dates = [
        ['TxnDate', '>=', txnDateFrom, 'Invoice Date From'],
        ['TxnDate', '<=', txnDateTo, 'Invoice Date To'],
        ['DueDate', '>=', dueDateFrom, 'Due Date From'],
        ['DueDate', '<=', dueDateTo, 'Due Date To']
    ];
    for (const [field, operator, value, label] of dates) {
        const date = toQueryDate(context, value, label);
        if (date) conditions.push(`${field} ${operator} ${quote(date)}`);
    }

    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
    return `SELECT * FROM Invoice${where} ORDER BY TxnDate DESC MAXRESULTS ${lib.MAX_RESULTS}`;
}

module.exports = {

    ITEM_SCHEMA,

    buildQuery,

    async receive(context) {

        const { outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Invoices', value: 'result' });
        }

        const query = buildQuery(context, context.messages.in.content);
        const { data } = await makeRequest({
            context,
            options: {
                path: `v3/company/${context.profileInfo.companyId}/query?minorversion=${lib.MINOR_VERSION}&query=${encodeURIComponent(query)}`,
                method: 'GET'
            }
        });

        const invoices = data?.QueryResponse?.Invoice || [];
        if (!invoices.length) {
            return context.sendJson({ query }, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: invoices });
    }
};
