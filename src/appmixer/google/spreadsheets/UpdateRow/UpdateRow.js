'use strict';
const commons = require('../../google-commons');
const { normalizeHeader, toCellValue, isBadRequestError, quoteSheetTitle } = require('../common');
const { sheets: googleSheets } = require('@googleapis/sheets');

// Inputs of the component that are not worksheet columns.
const OWN_INPUTS = ['rowNumber', 'valueInputOption'];

/**
 * Map the column values of the input message to the header columns. A column the
 * user left empty becomes null: the Sheets API skips null values, so that cell keeps
 * its current content. Trailing skipped columns are dropped.
 * @param {string[]} headerValues
 * @param {Object} content
 * @returns {Array}
 */
function toRowValues(headerValues, content) {

    const normalizedValues = {};
    Object.keys(content).forEach(key => {
        if (OWN_INPUTS.includes(key)) return;
        normalizedValues[normalizeHeader(key)] = content[key];
    });

    const row = headerValues.map(column => {
        const value = normalizedValues[normalizeHeader(column)];
        if (value === undefined || value === null || value === '') {
            return null;
        }
        return toCellValue(value);
    });
    while (row.length && row[row.length - 1] === null) {
        row.pop();
    }
    return row;
}

/**
 * Update the cells of an existing row, chosen by its row number.
 * @extends {Component}
 */
module.exports = {

    async receive(context) {

        const sheets = googleSheets('v4');
        const auth = commons.getOauth2Client(context.auth);
        const { sheetId, worksheetId } = context.properties;
        const content = context.messages.in.content;
        const rowNumber = Number(content.rowNumber);
        const valueInputOption = content.valueInputOption || 'USER_ENTERED';

        if (!Number.isInteger(rowNumber) || rowNumber < 2) {
            throw new context.CancelError(
                `Row number must be a whole number of 2 or more (row 1 is the header row), got "${content.rowNumber}".`
            );
        }

        const worksheetName = worksheetId.split('/').slice(1).join('/');
        const quotedName = quoteSheetTitle(worksheetName);
        const { data: header } = await sheets.spreadsheets.values.get({
            auth,
            spreadsheetId: sheetId,
            range: `${quotedName}!1:1`
        });
        const headerValues = header.values ? header.values[0] : [];
        if (headerValues.length === 0) {
            throw new context.CancelError('No headers found in the worksheet.');
        }

        const row = toRowValues(headerValues, content);
        if (row.length === 0) {
            throw new context.CancelError('Fill in at least one column to update.');
        }

        let response;
        try {
            response = await sheets.spreadsheets.values.update({
                auth,
                spreadsheetId: sheetId,
                range: `${quotedName}!A${rowNumber}`,
                valueInputOption,
                requestBody: {
                    majorDimension: 'ROWS',
                    values: [row]
                }
            });
        } catch (err) {
            // A 400 is an invalid request; a retry fails the same way.
            if (isBadRequestError(err)) {
                throw new context.CancelError(`Google Sheets rejected the update: ${err.message}`);
            }
            throw err;
        }

        const result = response.data || {};
        return context.sendJson({
            spreadsheetId: result.spreadsheetId,
            rowNumber,
            updatedRange: result.updatedRange,
            updatedRows: result.updatedRows || 0,
            updatedColumns: result.updatedColumns || 0,
            updatedCells: result.updatedCells || 0
        }, 'out');
    },

    toRowValues
};
