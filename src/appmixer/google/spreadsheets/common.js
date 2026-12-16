'use strict';
const commons = require('../google-commons');
const { GoogleSpreadsheet } = require('google-spreadsheet');
const { parse } = require('@fast-csv/parse');
const https = require('https');
const http = require('http');
const { URL } = require('url');
const Stream = require('stream');

const stringIsAValidUrl = s => {

    try {
        const url = new URL(s);
        return url.protocol;
    } catch (err) {
        return false;
    }
};

const getHeader = async (context, sheetId, worksheetId) => {

    const doc = new GoogleSpreadsheet(sheetId);
    doc.useOAuth2Client(commons.getAuthLibraryOAuth2Client(context.auth));
    await doc.loadInfo();
    const sheet = doc.sheetsById[worksheetId.split('/')[0]];

    await sheet.loadCells('1:1');
    const cellA1 = sheet.getCell(0, 0);
    if (cellA1.value) {
        await sheet.loadHeaderRow();
    }

    return sheet.headerValues || [];
};

/**
 * @param {Context} context
 * @param {string} fileSource - either Appmixer File ID or URL
 * @param delimiter
 * @param destroy
 * @param skipRows
 * @returns {AsyncGenerator<any, void, *>}
 */
async function* loadFile(context, fileSource, delimiter, destroy, skipRows = 0) {

    let readStream;
    let protocol = stringIsAValidUrl(fileSource);
    if (protocol) {
        readStream = new Stream.PassThrough();
        if (protocol === 'http:') {
            http.get(fileSource, (response) => {
                response.pipe(readStream);
            });
        } else if (protocol === 'https:') {
            https.get(fileSource, (response) => {
                response.pipe(readStream);
            });
        } else {
            throw new context.CancelError('Unsupported protocol: ' + protocol);
        }
    } else {
        readStream = await context.getFileReadStream(fileSource);
    }

    const parser = parse({
        delimiter: delimiter,
        trim: true,
        skipRows
    });
    readStream.pipe(parser);
    for await (const row of parser) {
        yield row;
        destroy && parser.destroy();
    }
}

/**
 * Normalize a spreadsheet header string for flexible matching.
 * Trims whitespace, replaces line breaks with a single space, and
 * collapses any remaining sequences of whitespace to a single space.
 * @param {string} header
 * @returns {string}
 */
function normalizeHeader(header) {
    if (typeof header !== 'string') return header;
    return header
        .replace(/[\r\n]+/g, ' ')  // line breaks → space
        .replace(/\s+/g, ' ')       // collapse repeated whitespace
        .trim();
}

/**
 * Convert a value to something a Google Sheets cell accepts. A cell holds only a
 * string, number or boolean; the Sheets API rejects an object or array with
 * 400 "Invalid values[...]". Objects and arrays are written as JSON strings,
 * null/undefined as an empty cell. Strings, numbers and booleans (0, false) pass unchanged.
 * @param {*} value
 * @returns {string|number|boolean}
 */
function toCellValue(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') return JSON.stringify(value);
    return value;
}

/**
 * True when a Google API error is a 400 (invalid request). Such a request fails
 * the same way on every attempt, so it must not be retried.
 * @param {Error} err
 * @returns {boolean}
 */
function isBadRequestError(err) {
    if (!err) return false;
    const status = err.response?.status ?? err.status ?? err.code;
    return Number(status) === 400;
}

/**
 * Quote a worksheet title for use in an A1 range ('My Sheet'!A1). Single quotes
 * inside the title are doubled, as the Sheets A1 notation requires.
 * @param {string} title
 * @returns {string}
 */
function quoteSheetTitle(title) {
    return `'${String(title).replace(/'/g, '\'\'')}'`;
}

/**
 * Split a comma-separated list (or an array) into trimmed, non-empty strings.
 * @param {string|Array} value
 * @returns {string[]}
 */
function parseList(value) {
    if (value === undefined || value === null || value === '') return [];
    const items = Array.isArray(value) ? value : String(value).split(',');
    return items.map(item => String(item).trim()).filter(item => item.length > 0);
}

/**
 * Find the worksheet a Worksheet input points to. The input is normally the
 * "<sheetId>/<title>" value of the Worksheet dropdown; a bare numeric sheet ID or a
 * worksheet title (for example mapped from another component) is looked up in the
 * spreadsheet.
 * @param {Object} context
 * @param {Object} sheets - @googleapis/sheets client
 * @param {Object} auth - OAuth2 client
 * @param {string} spreadsheetId
 * @param {string|number} worksheetId
 * @returns {Promise<{gid: number, title: string}>}
 */
async function resolveWorksheet(context, sheets, auth, spreadsheetId, worksheetId) {

    const value = String(worksheetId ?? '').trim();
    if (!value) {
        throw new context.CancelError('Worksheet is required!');
    }
    const slash = value.indexOf('/');
    if (slash > 0 && /^\d+$/.test(value.slice(0, slash)) && value.length > slash + 1) {
        return { gid: Number(value.slice(0, slash)), title: value.slice(slash + 1) };
    }

    const { data } = await sheets.spreadsheets.get({
        auth,
        spreadsheetId,
        fields: 'sheets.properties(sheetId,title)'
    });
    const worksheets = (data.sheets || []).map(sheet => sheet.properties || {});
    const found = /^\d+$/.test(value)
        ? worksheets.find(ws => String(ws.sheetId) === value)
        : worksheets.find(ws => ws.title === value);
    if (!found) {
        throw new context.CancelError(`Worksheet "${value}" was not found in the spreadsheet.`);
    }
    return { gid: found.sheetId, title: found.title };
}

module.exports = {
    getHeader,
    loadFile,
    normalizeHeader,
    toCellValue,
    isBadRequestError,
    quoteSheetTitle,
    parseList,
    resolveWorksheet
};
