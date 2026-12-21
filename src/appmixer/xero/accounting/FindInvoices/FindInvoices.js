'use strict';
const { sendArrayOutput, getOutputPortOptions } = require('../../commons');
const XeroClient = require('../../XeroClient');

const outputPortName = 'out';

// A Find component reads one page. 100 is the page size that Xero documents for invoices with
// line items. A larger page is not safe with the 6 s timeout of XeroClient.
const PAGE_SIZE = 100;

const ITEM_SCHEMA = {
    type: 'object',
    required: ['InvoiceID', 'Type', 'Status'],
    properties: {
        InvoiceID: { type: 'string', title: 'Invoice ID', example: 'd4e5f6a7-b8c9-0123-defa-345678901234' },
        InvoiceNumber: { type: 'string', title: 'Invoice Number', example: 'INV-2026-0035' },
        Type: { type: 'string', title: 'Type', example: 'ACCREC' },
        Status: { type: 'string', title: 'Status', example: 'AUTHORISED' },
        Reference: { type: 'string', title: 'Reference', example: 'Website redesign - phase 2' },
        Contact: {
            type: 'object',
            title: 'Contact',
            example: { ContactID: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890', Name: 'TechStart Inc.' },
            properties: {
                ContactID: { type: 'string', title: 'Contact.Contact ID' },
                Name: { type: 'string', title: 'Contact.Name' }
            }
        },
        Date: { type: 'string', title: 'Date', example: '/Date(1774051200000+0000)/' },
        DateString: { type: 'string', title: 'Date String', example: '2026-03-21T00:00:00' },
        DueDate: { type: 'string', title: 'Due Date', example: '/Date(1776643200000+0000)/' },
        DueDateString: { type: 'string', title: 'Due Date String', example: '2026-04-20T00:00:00' },
        ExpectedPaymentDate: {
            type: 'string', title: 'Expected Payment Date', example: '/Date(1776211200000+0000)/'
        },
        ExpectedPaymentDateString: {
            type: 'string', title: 'Expected Payment Date String', example: '2026-04-15T00:00:00'
        },
        PlannedPaymentDate: {
            type: 'string', title: 'Planned Payment Date', example: '/Date(1776643200000+0000)/'
        },
        PlannedPaymentDateString: {
            type: 'string', title: 'Planned Payment Date String', example: '2026-04-20T00:00:00'
        },
        LineAmountTypes: { type: 'string', title: 'Line Amount Types', example: 'Exclusive' },
        LineItems: {
            type: 'array',
            title: 'Line Items',
            example: [
                {
                    LineItemID: '7c3a5b19-2e84-4d06-9a1f-8b5c0d2e4f63',
                    Description: 'Design consultancy',
                    Quantity: 8.0,
                    UnitAmount: 400.0,
                    AccountCode: '200',
                    AccountID: '2a9b7c14-6d38-4e52-8f01-3b4c5d6e7f80',
                    ItemCode: 'CONSULT',
                    TaxType: 'OUTPUT2',
                    TaxAmount: 480.0,
                    LineAmount: 3200.0,
                    DiscountRate: 0.0,
                    Tracking: [
                        {
                            TrackingCategoryID: 'c1f7a4d2-8b39-4e05-9d6a-1f2b3c4d5e60',
                            TrackingOptionID: '5b8e2f61-0c47-4a93-b1d5-7e6f8a9b0c12',
                            Name: 'Region',
                            Option: 'North'
                        }
                    ]
                }
            ],
            items: {
                type: 'object',
                properties: {
                    LineItemID: { type: 'string', title: 'Line Item ID' },
                    Description: { type: 'string', title: 'Description' },
                    Quantity: { type: 'number', title: 'Quantity' },
                    UnitAmount: { type: 'number', title: 'Unit Amount' },
                    AccountCode: { type: 'string', title: 'Account Code' },
                    AccountID: { type: 'string', title: 'Account ID' },
                    ItemCode: { type: 'string', title: 'Item Code' },
                    TaxType: { type: 'string', title: 'Tax Type' },
                    TaxAmount: { type: 'number', title: 'Tax Amount' },
                    LineAmount: { type: 'number', title: 'Line Amount' },
                    DiscountRate: { type: 'number', title: 'Discount Rate' },
                    DiscountAmount: { type: 'number', title: 'Discount Amount' },
                    DiscountEnteredAsPercent: { type: 'boolean', title: 'Discount Entered As Percent' },
                    Tracking: {
                        type: 'array',
                        title: 'Tracking',
                        items: {
                            type: 'object',
                            properties: {
                                TrackingCategoryID: { type: 'string', title: 'Tracking Category ID' },
                                TrackingOptionID: { type: 'string', title: 'Tracking Option ID' },
                                Name: { type: 'string', title: 'Name' },
                                Option: { type: 'string', title: 'Option' }
                            }
                        }
                    }
                }
            }
        },
        SubTotal: { type: 'number', title: 'Sub Total', example: 3200.0 },
        TotalTax: { type: 'number', title: 'Total Tax', example: 480.0 },
        Total: { type: 'number', title: 'Total', example: 3680.0 },
        TotalDiscount: { type: 'number', title: 'Total Discount', example: 0.0 },
        AmountDue: { type: 'number', title: 'Amount Due', example: 3680.0 },
        AmountPaid: { type: 'number', title: 'Amount Paid', example: 0.0 },
        AmountCredited: { type: 'number', title: 'Amount Credited', example: 0.0 },
        CurrencyCode: { type: 'string', title: 'Currency Code', example: 'USD' },
        CurrencyRate: { type: 'number', title: 'Currency Rate', example: 1.0 },
        FullyPaidOnDate: { type: 'string', title: 'Fully Paid On Date', example: '/Date(1776643200000+0000)/' },
        UpdatedDateUTC: { type: 'string', title: 'Updated Date UTC', example: '/Date(1774059000000+0000)/' },
        RepeatingInvoiceID: {
            type: 'string', title: 'Repeating Invoice ID', example: '428c0d75-909f-4b04-8403-a48dc27283b0'
        },
        BrandingThemeID: { type: 'string', title: 'Branding Theme ID', example: '324587a9-7eed-46c0-ad47-6f2a7fbd0b9d' },
        Url: { type: 'string', title: 'Url', example: 'https://in.xero.com/AQ2KZDPHWLA6ZJKHVQNP' },
        SentToContact: { type: 'boolean', title: 'Sent To Contact', example: false },
        IsDiscounted: { type: 'boolean', title: 'Is Discounted', example: false },
        HasAttachments: { type: 'boolean', title: 'Has Attachments', example: false },
        HasErrors: { type: 'boolean', title: 'Has Errors', example: false },
        Payments: {
            type: 'array',
            title: 'Payments',
            example: [
                {
                    PaymentID: 'f0a1b2c3-d4e5-4f60-8a91-2b3c4d5e6f70',
                    Date: '/Date(1774656000000+0000)/',
                    Amount: 1200.0,
                    CurrencyRate: 1.0
                }
            ],
            items: { type: 'object' }
        },
        CreditNotes: { type: 'array', title: 'Credit Notes', example: [], items: { type: 'object' } },
        Prepayments: { type: 'array', title: 'Prepayments', example: [], items: { type: 'object' } },
        Overpayments: { type: 'array', title: 'Overpayments', example: [], items: { type: 'object' } }
    }
};

/**
 * @param {string} date YYYY-MM-DD
 * @returns {string} The date as a DateTime() literal of a Xero where filter.
 */
function toWhereDate(date) {

    return `DateTime(${date.replace(/-/g, ', ')})`;
}

module.exports = {

    ITEM_SCHEMA,

    async receive(context) {

        const generateOutputPortOptions = context.properties.generateOutputPortOptions;
        const {
            tenantId, Type, Status, ContactID, Reference, DateFrom, DateTo, ModifiedAfter, outputType
        } = context.messages.in.content;

        if (generateOutputPortOptions) {
            return this.getOutputPortOptions(context, outputType);
        }

        if (!tenantId) {
            throw new context.CancelError('Tenant ID is required.');
        }

        const where = [];
        if (Type) {
            where.push(`Type=="${Type}"`);
        }
        if (Reference) {
            // Xero does not document an escape for a quote inside a where string. A wrong guess
            // returns no match, and a flow that checks for a duplicate then creates one.
            if (Reference.includes('"')) {
                throw new context.CancelError('Reference must not contain a double quote (").');
            }
            where.push(`Reference=="${Reference}"`);
        }
        if (DateFrom) {
            where.push(`Date>=${toWhereDate(DateFrom)}`);
        }
        if (DateTo) {
            where.push(`Date<=${toWhereDate(DateTo)}`);
        }

        // The page param makes Xero return the line items of each invoice.
        const params = { page: 1, pageSize: PAGE_SIZE, order: 'UpdatedDateUTC DESC' };
        if (where.length) {
            params.where = where.join(' AND ');
        }
        if (Status) {
            params.Statuses = Status;
        }
        if (ContactID) {
            params.ContactIDs = ContactID;
        }

        const headers = {};
        if (ModifiedAfter) {
            headers['If-Modified-Since'] = ModifiedAfter;
        }

        const xc = new XeroClient(context, tenantId);
        const { Invoices: records } = await xc.request('GET', '/api.xro/2.0/Invoices', { params, headers });

        if (!records || records.length === 0) {
            return context.sendJson({}, 'notFound');
        }

        return sendArrayOutput({
            context,
            outputPortName,
            outputType,
            records
        });
    },

    getOutputPortOptions(context, outputType) {

        return getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
            label: 'Invoices',
            outputPortName
        });
    }
};
