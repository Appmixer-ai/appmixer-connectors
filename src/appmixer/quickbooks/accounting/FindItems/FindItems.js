'use strict';

const { makeRequest } = require('../../commons');
const lib = require('../../lib');

// The output contract of ONE item (product or service).
// Declared above module.exports (see 07-component-types.md, ITEM_SCHEMA).
const ITEM_SCHEMA = {
    type: 'object',
    required: ['Id', 'SyncToken', 'Name', 'Type', 'Active'],
    properties: {
        Id: { type: 'string', title: 'Item ID', example: '1' },
        SyncToken: { type: 'string', title: 'Sync Token', example: '0' },
        Name: { type: 'string', title: 'Name', example: 'Website hosting' },
        FullyQualifiedName: { type: 'string', title: 'Fully Qualified Name', example: 'Hosting:Website hosting' },
        Sku: { type: 'string', title: 'SKU', example: 'HOST-M' },
        Type: { type: 'string', title: 'Type', example: 'Service' },
        Active: { type: 'boolean', title: 'Active', example: true },
        Description: { type: 'string', title: 'Description', example: 'Monthly website hosting' },
        UnitPrice: { type: 'number', title: 'Unit Price', example: 25 },
        PurchaseCost: { type: 'number', title: 'Purchase Cost', example: 0 },
        Taxable: { type: 'boolean', title: 'Taxable', example: false },
        TrackQtyOnHand: { type: 'boolean', title: 'Track Quantity On Hand', example: false },
        QtyOnHand: { type: 'number', title: 'Quantity On Hand', example: 0 },
        IncomeAccountRef: {
            type: 'object',
            title: 'Income Account',
            required: ['value'],
            properties: {
                value: { type: 'string', title: 'Income Account.ID', example: '79' },
                name: { type: 'string', title: 'Income Account.Name', example: 'Sales of Product Income' }
            }
        },
        ExpenseAccountRef: {
            type: 'object',
            title: 'Expense Account',
            required: ['value'],
            properties: {
                value: { type: 'string', title: 'Expense Account.ID', example: '80' },
                name: { type: 'string', title: 'Expense Account.Name', example: 'Cost of Goods Sold' }
            }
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

const ITEM_TYPES = ['Service', 'Inventory', 'NonInventory', 'Group', 'Category'];

/**
 * Builds the item query from the inputs.
 * @see https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/item#query-an-item
 * @returns {string}
 */
function buildQuery(context, inputs) {

    const { name, sku, type, active = 'active' } = inputs;
    const { quoteQueryValue: quote, isSet } = lib;
    const conditions = [];

    if (isSet(name)) {
        // LIKE takes % as the wildcard; QuickBooks has no escape for a literal % in the search text.
        conditions.push(`Name LIKE ${quote('%' + String(name).trim() + '%')}`);
    }
    if (isSet(sku)) conditions.push(`Sku = ${quote(sku)}`);
    if (isSet(type)) {
        if (!ITEM_TYPES.includes(type)) {
            throw new context.CancelError(`Type must be one of ${ITEM_TYPES.join(', ')}.`);
        }
        conditions.push(`Type = ${quote(type)}`);
    }

    // QuickBooks returns only active list entities unless the query asks for inactive ones.
    if (active === 'inactive') {
        conditions.push('Active = false');
    } else if (active === 'all') {
        conditions.push('Active IN (true, false)');
    } else if (isSet(active) && active !== 'active') {
        throw new context.CancelError(`Unsupported active status ${active}.`);
    }

    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
    return `SELECT * FROM Item${where} ORDER BY Name MAXRESULTS ${lib.MAX_RESULTS}`;
}

module.exports = {

    ITEM_SCHEMA,

    buildQuery,

    async receive(context) {

        const { outputType } = context.messages.in.content;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, { label: 'Items', value: 'result' });
        }

        const query = buildQuery(context, context.messages.in.content);
        const { data } = await makeRequest({
            context,
            options: {
                path: `v3/company/${context.profileInfo.companyId}/query?minorversion=${lib.MINOR_VERSION}&query=${encodeURIComponent(query)}`,
                method: 'GET'
            }
        });

        const items = data?.QueryResponse?.Item || [];
        if (!items.length) {
            return context.sendJson({ query }, 'notFound');
        }

        return lib.sendArrayOutput({ context, outputType, records: items });
    }
};
