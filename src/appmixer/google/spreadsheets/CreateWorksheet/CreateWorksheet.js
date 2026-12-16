'use strict';
const commons = require('../../google-commons');
const { isBadRequestError, parseList, quoteSheetTitle } = require('../common');
const { sheets: googleSheets } = require('@googleapis/sheets');

/**
 * Add a new worksheet (tab) to a spreadsheet, optionally with a header row.
 * @extends {Component}
 */
module.exports = {

    async receive(context) {

        const sheets = googleSheets('v4');
        const auth = commons.getOauth2Client(context.auth);
        const { sheetId, title, index, headers } = context.messages.in.content;

        if (!sheetId) {
            throw new context.CancelError('Spreadsheet is required!');
        }
        if (!title || !String(title).trim()) {
            throw new context.CancelError('Title is required!');
        }
        const properties = { title: String(title).trim() };
        if (index !== undefined && index !== null && index !== '') {
            const position = Number(index);
            if (!Number.isInteger(position) || position < 0) {
                throw new context.CancelError(`Index must be a whole number of 0 or more, got "${index}".`);
            }
            properties.index = position;
        }

        let response;
        try {
            response = await sheets.spreadsheets.batchUpdate({
                auth,
                spreadsheetId: sheetId,
                requestBody: { requests: [{ addSheet: { properties } }] }
            });
        } catch (err) {
            if (isBadRequestError(err)) {
                throw new context.CancelError(`Google Sheets rejected the worksheet: ${err.message}`);
            }
            throw err;
        }

        const added = response.data?.replies?.[0]?.addSheet?.properties || {};

        const headerRow = parseList(headers);
        if (headerRow.length) {
            await sheets.spreadsheets.values.update({
                auth,
                spreadsheetId: sheetId,
                range: `${quoteSheetTitle(added.title)}!A1`,
                valueInputOption: 'RAW',
                requestBody: { majorDimension: 'ROWS', values: [headerRow] }
            });
        }

        return context.sendJson({
            spreadsheetId: response.data?.spreadsheetId || sheetId,
            worksheetId: `${added.sheetId}/${added.title}`,
            gid: added.sheetId,
            title: added.title,
            index: added.index
        }, 'out');
    }
};
