'use strict';
const commons = require('../../google-commons');
const { isBadRequestError, parseList } = require('../common');
const { sheets: googleSheets } = require('@googleapis/sheets');

/**
 * Create a new spreadsheet.
 * @extends {Component}
 */
module.exports = {

    async receive(context) {

        const sheets = googleSheets('v4');
        const { title, worksheetNames } = context.messages.in.content;

        if (!title || !String(title).trim()) {
            throw new context.CancelError('Title is required!');
        }

        const requestBody = { properties: { title: String(title).trim() } };
        const names = parseList(worksheetNames);
        if (names.length) {
            requestBody.sheets = names.map(name => ({ properties: { title: name } }));
        }

        let response;
        try {
            response = await sheets.spreadsheets.create({
                auth: commons.getOauth2Client(context.auth),
                requestBody
            });
        } catch (err) {
            if (isBadRequestError(err)) {
                throw new context.CancelError(`Google Sheets rejected the spreadsheet: ${err.message}`);
            }
            throw err;
        }

        const spreadsheet = response.data || {};
        const worksheets = (spreadsheet.sheets || []).map(sheet => {
            const props = sheet.properties || {};
            return {
                worksheetId: `${props.sheetId}/${props.title}`,
                gid: props.sheetId,
                title: props.title,
                index: props.index
            };
        });

        return context.sendJson({
            spreadsheetId: spreadsheet.spreadsheetId,
            spreadsheetUrl: spreadsheet.spreadsheetUrl,
            title: spreadsheet.properties?.title,
            worksheetId: worksheets[0]?.worksheetId,
            worksheets
        }, 'out');
    }
};
