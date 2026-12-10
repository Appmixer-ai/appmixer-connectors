'use strict';

const lib = require('../lib');

const ITEM_SCHEMA = lib.ROW_SCHEMA;

/**
 * The request body of searchAnalytics.query from the component inputs.
 * @param {object} context
 * @param {object} input
 * @returns {{body: object, dimensions: string[]}}
 */
function buildQuery(context, input) {

    const {
        startDate, endDate, dimensions: rawDimensions, type, dataState, aggregationType,
        filterDimension, filterOperator, filterExpression, dimensionFilterGroups, rowLimit, startRow
    } = input;

    const body = {
        startDate: lib.toDate(context, startDate, 'Start Date'),
        endDate: lib.toDate(context, endDate, 'End Date')
    };
    if (body.startDate > body.endDate) {
        throw new context.CancelError('Start Date must not be after End Date.');
    }

    const dimensions = rawDimensions ? lib.normalizeMultiselectInput(rawDimensions, context, 'Dimensions') : [];
    for (const dimension of dimensions) {
        if (!lib.DIMENSIONS.includes(dimension)) {
            throw new context.CancelError(`Unknown dimension "${dimension}". Use one of: ${lib.DIMENSIONS.join(', ')}.`);
        }
    }
    if (dimensions.length) {
        body.dimensions = dimensions;
    }

    if (type) body.type = type;
    if (dataState) body.dataState = dataState;
    if (aggregationType) body.aggregationType = aggregationType;

    let groups = [];
    const advanced = lib.parseJsonInput(context, dimensionFilterGroups, 'Dimension Filter Groups');
    if (advanced !== undefined) {
        if (!Array.isArray(advanced)) {
            throw new context.CancelError('Dimension Filter Groups must be a JSON array of filter groups.');
        }
        groups = advanced;
    }
    if (filterExpression !== undefined && filterExpression !== null && filterExpression !== '') {
        if (!filterDimension) {
            throw new context.CancelError('Filter Dimension is required when Filter Expression is set.');
        }
        groups.push({
            groupType: 'and',
            filters: [{ dimension: filterDimension, operator: filterOperator || 'equals', expression: String(filterExpression) }]
        });
    }
    if (groups.length) {
        body.dimensionFilterGroups = groups;
    }

    if (rowLimit !== undefined && rowLimit !== null && rowLimit !== '') {
        const limit = Number(rowLimit);
        if (!Number.isInteger(limit) || limit < 1 || limit > lib.MAX_ROW_LIMIT) {
            throw new context.CancelError(`Row Limit must be a whole number from 1 to ${lib.MAX_ROW_LIMIT}.`);
        }
        body.rowLimit = limit;
    }
    if (startRow !== undefined && startRow !== null && startRow !== '') {
        const start = Number(startRow);
        if (!Number.isInteger(start) || start < 0) {
            throw new context.CancelError('Start Row must be a whole number, 0 or more.');
        }
        body.startRow = start;
    }

    return { body, dimensions };
}

module.exports = {

    ITEM_SCHEMA,

    buildQuery,

    async receive(context) {

        const input = context.messages.in.content;
        const { siteUrl, outputType } = input;

        if (context.properties.generateOutputPortOptions) {
            return lib.getOutputPortOptions(context, outputType, ITEM_SCHEMA.properties, {
                label: 'Rows',
                value: 'result'
            });
        }

        if (!siteUrl) {
            throw new context.CancelError('Site URL is required!');
        }
        const { body, dimensions } = buildQuery(context, input);

        const data = await lib.request(context, {
            method: 'POST',
            path: `${lib.sitePath(context, siteUrl)}/searchAnalytics/query`,
            data: body
        });
        const rows = (data?.rows || []).map(row => lib.mapRow(row, dimensions));

        // A report without rows (no traffic in the range) is a valid answer, not an error:
        // "All items at once" sends an empty list.
        return lib.sendArrayOutput({ context, outputType, records: rows });
    }
};
