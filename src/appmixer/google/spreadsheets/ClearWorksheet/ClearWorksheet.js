'use strict';
const commons = require('../../google-commons');
const { isBadRequestError, quoteSheetTitle, resolveWorksheet } = require('../common');
const { sheets: googleSheets } = require('@googleapis/sheets');

/**
 * Clear the values of a worksheet or of a range in it. Formatting is kept.
 * @extends {Component}
 */
module.exports = {

    async receive(context) {

        const sheets = googleSheets('v4');
        const auth = commons.getOauth2Client(context.auth);
        const { sheetId, worksheetId, range } = context.messages.in.content;

        if (!sheetId) {
            throw new context.CancelError('Spreadsheet is required!');
        }

        const cellRange = range === undefined || range === null ? '' : String(range).trim();
        if (cellRange.includes('!')) {
            throw new context.CancelError(
                `Range must not include a worksheet name: use for example "A2:Z", got "${cellRange}".`
            );
        }

        const { title } = await resolveWorksheet(context, sheets, auth, sheetId, worksheetId);
        const target = cellRange ? `${quoteSheetTitle(title)}!${cellRange}` : quoteSheetTitle(title);

        let response;
        try {
            response = await sheets.spreadsheets.values.clear({
                auth,
                spreadsheetId: sheetId,
                range: target,
                requestBody: {}
            });
        } catch (err) {
            if (isBadRequestError(err)) {
                throw new context.CancelError(`Google Sheets rejected the range "${target}": ${err.message}`);
            }
            throw err;
        }

        return context.sendJson({
            spreadsheetId: response.data?.spreadsheetId || sheetId,
            clearedRange: response.data?.clearedRange
        }, 'out');
    }
};
