'use strict';
const commons = require('../../google-commons');
const { isBadRequestError, resolveWorksheet } = require('../common');
const { sheets: googleSheets } = require('@googleapis/sheets');

/**
 * Delete a worksheet (tab) from a spreadsheet.
 * @extends {Component}
 */
module.exports = {

    async receive(context) {

        const sheets = googleSheets('v4');
        const auth = commons.getOauth2Client(context.auth);
        const { sheetId, worksheetId } = context.messages.in.content;

        if (!sheetId) {
            throw new context.CancelError('Spreadsheet is required!');
        }

        const { gid } = await resolveWorksheet(context, sheets, auth, sheetId, worksheetId);

        try {
            await sheets.spreadsheets.batchUpdate({
                auth,
                spreadsheetId: sheetId,
                requestBody: { requests: [{ deleteSheet: { sheetId: gid } }] }
            });
        } catch (err) {
            if (isBadRequestError(err)) {
                throw new context.CancelError(`Google Sheets could not delete the worksheet: ${err.message}`);
            }
            throw err;
        }

        return context.sendJson({}, 'out');
    }
};
