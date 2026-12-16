'use strict';

const pathModule = require('path');

const DEFAULT_PREFIX = 'quickbooks-objects-export';

/** QuickBooks minor version the new components send. Versions below 75 are no longer supported. */
const MINOR_VERSION = 75;

/** The largest page a QuickBooks query returns (MAXRESULTS). */
const MAX_RESULTS = 1000;

// One CSV cell per RFC 4180: null/undefined → empty, objects → JSON, and a value
// holding a comma, a double quote or a line break is quoted with inner quotes doubled.
const csvCell = (value) => {
    if (value == null) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

const toCsv = (records) => {
    // An empty result set is ordinary (new account, filter matches nothing): an empty file, not a crash.
    if (!records.length) return '';
    // Cells are taken by header column, not Object.values(record), so a record with
    // a different key order or a missing key stays under the right header.
    const columns = Object.keys(records[0]);
    const rows = records.map(record => columns.map(column => csvCell(record[column])).join(','));
    return [columns.map(csvCell).join(','), ...rows].join('\n');
};

/**
 * Quote a value for a QuickBooks query (`WHERE Name = '...'`). A backslash and a single
 * quote inside the value are escaped with a backslash, so the value cannot end the string.
 * @param {string|number} value
 * @returns {string} The quoted value, e.g. `'O\\'Brien'`.
 */
function quoteQueryValue(value) {

    return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

/**
 * Normalize a date input to YYYY-MM-DD. The designer sends a date, a variable may send a
 * full ISO date-time; both are cut to the date part.
 * @returns {string|undefined}
 */
function toQueryDate(context, value, fieldName) {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value).trim());
    if (!match) {
        throw new context.CancelError(`${fieldName} must be a date in the format YYYY-MM-DD.`);
    }
    return match[1];
}

/**
 * Builds the `Line` array of a sales transaction (estimate, sales receipt) from either the
 * inspector's line item rows or the raw Line Items JSON.
 * A row's Amount defaults to Quantity × Unit Price when both are set.
 * @param {object} context
 * @param {object} lineItems Expression input, `{ AND: [{ itemId, description, quantity, unitPrice, amount }] }`.
 * @param {string} lineItemsJSON Raw JSON array of QuickBooks Line objects.
 * @returns {Array<object>}
 */
function buildSalesLines(context, lineItems, lineItemsJSON) {

    if (lineItemsJSON && String(lineItemsJSON).trim()) {
        let lines;
        try {
            lines = typeof lineItemsJSON === 'string' ? JSON.parse(lineItemsJSON) : lineItemsJSON;
        } catch (e) {
            throw new context.CancelError('Invalid JSON in "Line Items JSON".');
        }
        if (!Array.isArray(lines) || !lines.length) {
            throw new context.CancelError('"Line Items JSON" must be a non-empty JSON array of line objects.');
        }
        return lines;
    }

    const rows = (lineItems?.AND || []).filter(row => row && Object.values(row).some(isSet));
    if (!rows.length) {
        throw new context.CancelError('Line Items are required! Add at least one line item or fill in Line Items JSON.');
    }

    return rows.map((row, index) => {
        const quantity = toNumber(context, row.quantity, `Line item ${index + 1}: Quantity`);
        const unitPrice = toNumber(context, row.unitPrice, `Line item ${index + 1}: Unit Price`);
        let amount = toNumber(context, row.amount, `Line item ${index + 1}: Amount`);
        if (amount === undefined) {
            if (quantity === undefined || unitPrice === undefined) {
                throw new context.CancelError(
                    `Line item ${index + 1}: Amount is required (or fill in both Quantity and Unit Price).`
                );
            }
            amount = Math.round(quantity * unitPrice * 100) / 100;
        }
        const detail = {};
        if (isSet(row.itemId)) detail.ItemRef = { value: String(row.itemId) };
        if (quantity !== undefined) detail.Qty = quantity;
        if (unitPrice !== undefined) detail.UnitPrice = unitPrice;
        const line = { DetailType: 'SalesItemLineDetail', Amount: amount, SalesItemLineDetail: detail };
        if (isSet(row.description)) line.Description = row.description;
        return line;
    });
}

function isSet(value) {

    return value !== undefined && value !== null && value !== '';
}

function toNumber(context, value, fieldName) {

    if (!isSet(value)) {
        return undefined;
    }
    const number = Number(value);
    if (Number.isNaN(number)) {
        throw new context.CancelError(`${fieldName} must be a number.`);
    }
    return number;
}

/**
 * Sets `target[key] = { value }` (a QuickBooks reference) only when the value is set.
 */
function setRef(target, key, value) {

    if (isSet(value)) {
        target[key] = { value: String(value) };
    }
}

module.exports = {

    MINOR_VERSION,
    MAX_RESULTS,
    quoteQueryValue,
    toQueryDate,
    buildSalesLines,
    isSet,
    toNumber,
    setRef,
    toCsv,

    async sendArrayOutput({
        context,
        outputPortName = 'out',
        outputType = 'array',
        records = []
    }) {
        if (outputType === 'first') {
            if (records.length === 0) {
                throw new context.CancelError('No records available for first output type');
            }
            await context.sendJson(
                { ...records[0], index: 0, count: records.length },
                outputPortName
            );
        } else if (outputType === 'object') {
            for (let index = 0; index < records.length; index++) {
                await context.sendJson(
                    { ...records[index], index, count: records.length },
                    outputPortName
                );
            }
        } else if (outputType === 'array') {
            await context.sendJson({ result: records, count: records.length }, outputPortName);
        } else if (outputType === 'file') {
            const csvString = toCsv(records);
            let buffer = Buffer.from(csvString, 'utf8');
            const componentName = context.flowDescriptor[context.componentId].label || context.componentId;
            const fileName = `${context.config.outputFilePrefix || DEFAULT_PREFIX}-${componentName}.csv`;
            const savedFile = await context.saveFileStream(pathModule.normalize(fileName), buffer);
            await context.log({ step: 'File was saved', fileName, fileId: savedFile.fileId });
            await context.sendJson({ fileId: savedFile.fileId }, outputPortName);
        } else {
            throw new context.CancelError('Unsupported outputType ' + outputType);
        }
    },

    getOutputPortOptions(context, outputType, itemSchema, { label, value }) {
        if (outputType === 'object' || outputType === 'first') {
            const options = Object.keys(itemSchema)
                .reduce((res, field) => {
                    const schema = itemSchema[field];
                    const { title: label, ...schemaWithoutTitle } = schema;
                    res.push({ label, value: field, schema: schemaWithoutTitle });
                    return res;
                }, [{
                    label: 'Current Item Index',
                    value: 'index',
                    schema: { type: 'integer' }
                }, {
                    label: 'Items Count',
                    value: 'count',
                    schema: { type: 'integer' }
                }]);
            return context.sendJson(options, 'out');
        }

        if (outputType === 'array') {
            return context.sendJson([{
                label,
                value,
                schema: {
                    type: 'array',
                    items: { type: 'object', properties: itemSchema }
                }
            }], 'out');
        }

        if (outputType === 'file') {
            return context.sendJson([{ label: 'File ID', value: 'fileId' }], 'out');
        }
    }
};
