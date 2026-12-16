'use strict';
/* eslint-disable no-underscore-dangle */

// google.spreadsheets: UpdateRow, CreateSpreadsheet, CreateWorksheet, ClearWorksheet,
// DeleteWorksheet and the worksheet helpers in common.js (issue appmixer-components#3185).

const assert = require('assert');
const path = require('path');
const Module = require('module');
const sinon = require('sinon');
const { createMockContext } = require('../../utils');

const DIR = path.join(__dirname, '../../../src/appmixer/google/spreadsheets');

describe('google.spreadsheets worksheet components', function() {

    let originalLoad;
    const api = {};
    let UpdateRow;
    let CreateSpreadsheet;
    let CreateWorksheet;
    let ClearWorksheet;
    let DeleteWorksheet;
    let common;

    before(function() {
        ['get', 'create', 'batchUpdate', 'valuesGet', 'valuesUpdate', 'valuesClear'].forEach(name => {
            api[name] = sinon.stub();
        });
        const fakes = {
            '@googleapis/sheets': {
                sheets: () => ({
                    spreadsheets: {
                        get: api.get,
                        create: api.create,
                        batchUpdate: api.batchUpdate,
                        values: { get: api.valuesGet, update: api.valuesUpdate, clear: api.valuesClear }
                    }
                })
            },
            '@googleapis/oauth2': {
                auth: { OAuth2: function OAuth2() { this.setCredentials = () => {}; } }
            },
            'google-auth-library': { OAuth2Client: function OAuth2Client() {} },
            'google-spreadsheet': { GoogleSpreadsheet: function GoogleSpreadsheet() {} },
            '@fast-csv/parse': { parse: () => {} }
        };
        originalLoad = Module._load;
        Module._load = function(request, ...rest) {
            if (Object.prototype.hasOwnProperty.call(fakes, request)) return fakes[request];
            return originalLoad.call(this, request, ...rest);
        };
        UpdateRow = require(path.join(DIR, 'UpdateRow/UpdateRow.js'));
        CreateSpreadsheet = require(path.join(DIR, 'CreateSpreadsheet/CreateSpreadsheet.js'));
        CreateWorksheet = require(path.join(DIR, 'CreateWorksheet/CreateWorksheet.js'));
        ClearWorksheet = require(path.join(DIR, 'ClearWorksheet/ClearWorksheet.js'));
        DeleteWorksheet = require(path.join(DIR, 'DeleteWorksheet/DeleteWorksheet.js'));
        common = require(path.join(DIR, 'common.js'));
    });

    after(function() {
        Module._load = originalLoad;
        Object.keys(require.cache)
            .filter(file => file.startsWith(path.dirname(DIR)))
            .forEach(file => delete require.cache[file]);
    });

    let context;

    beforeEach(function() {
        context = createMockContext();
        Object.values(api).forEach(stub => stub.reset());
        context.auth = { clientId: 'id', clientSecret: 'secret', accessToken: 'token' };
        context.sendJson = sinon.stub().resolves();
    });

    const sent = () => context.sendJson.firstCall.args;
    const isCancel = message => err => {
        assert.strictEqual(err.name, 'CancelError');
        if (message) assert(err.message.includes(message), err.message);
        return true;
    };

    describe('UpdateRow', function() {

        beforeEach(function() {
            context.properties = { sheetId: 'ss-1', worksheetId: '0/Sheet 1' };
            api.valuesGet.resolves({ data: { values: [['Name', 'Email', 'Status', 'Notes']] } });
            api.valuesUpdate.resolves({ data: {
                spreadsheetId: 'ss-1', updatedRange: '\'Sheet 1\'!A5:C5', updatedRows: 1, updatedColumns: 2, updatedCells: 2
            } });
        });

        it('writes only the filled-in columns and skips the others with null', async function() {
            context.messages = { in: { content: { rowNumber: 5, Name: 'Ann', Status: 'done', Email: '' } } };

            await UpdateRow.receive(context);

            const params = api.valuesUpdate.firstCall.args[0];
            assert.strictEqual(params.spreadsheetId, 'ss-1');
            assert.strictEqual(params.range, '\'Sheet 1\'!A5');
            assert.strictEqual(params.valueInputOption, 'USER_ENTERED');
            // Null cells are skipped by the API; the trailing Notes column is dropped.
            assert.deepStrictEqual(params.requestBody.values, [['Ann', null, 'done']]);
            assert.strictEqual(api.valuesGet.firstCall.args[0].range, '\'Sheet 1\'!1:1');
            assert.deepStrictEqual(sent(), [{
                spreadsheetId: 'ss-1', rowNumber: 5, updatedRange: '\'Sheet 1\'!A5:C5',
                updatedRows: 1, updatedColumns: 2, updatedCells: 2
            }, 'out']);
        });

        it('keeps 0 and false, writes objects as JSON and honours Raw input', async function() {
            context.messages = { in: { content: {
                rowNumber: '3', valueInputOption: 'RAW', Name: 0, Email: false, Notes: { a: 1 }
            } } };

            await UpdateRow.receive(context);

            const params = api.valuesUpdate.firstCall.args[0];
            assert.strictEqual(params.valueInputOption, 'RAW');
            assert.deepStrictEqual(params.requestBody.values, [[0, false, null, '{"a":1}']]);
        });

        it('matches columns after header normalization', async function() {
            api.valuesGet.resolves({ data: { values: [['First\nName', 'Email']] } });
            context.messages = { in: { content: { rowNumber: 2, 'First Name': 'Bob' } } };

            await UpdateRow.receive(context);

            assert.deepStrictEqual(api.valuesUpdate.firstCall.args[0].requestBody.values, [['Bob']]);
        });

        it('rejects the header row and invalid row numbers', async function() {
            for (const rowNumber of [1, 0, -2, 2.5, 'abc', undefined]) {
                context.messages = { in: { content: { rowNumber, Name: 'x' } } };
                await assert.rejects(UpdateRow.receive(context), isCancel('Row number'));
            }
            assert(api.valuesUpdate.notCalled);
        });

        it('fails when no column is filled in', async function() {
            context.messages = { in: { content: { rowNumber: 4, Name: '' } } };
            await assert.rejects(UpdateRow.receive(context), isCancel('at least one column'));
            assert(api.valuesUpdate.notCalled);
        });

        it('turns a 400 into a CancelError', async function() {
            api.valuesUpdate.rejects(Object.assign(new Error('Invalid range'), { code: 400 }));
            context.messages = { in: { content: { rowNumber: 4, Name: 'x' } } };
            await assert.rejects(UpdateRow.receive(context), isCancel('Invalid range'));
        });
    });

    describe('CreateSpreadsheet', function() {

        it('creates the spreadsheet with the listed worksheets', async function() {
            api.create.resolves({ data: {
                spreadsheetId: 'new-1',
                spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/new-1/edit',
                properties: { title: 'Report' },
                sheets: [
                    { properties: { sheetId: 0, title: 'Data', index: 0 } },
                    { properties: { sheetId: 77, title: 'Summary', index: 1 } }
                ]
            } });
            context.messages = { in: { content: { title: ' Report ', worksheetNames: 'Data, Summary,' } } };

            await CreateSpreadsheet.receive(context);

            assert.deepStrictEqual(api.create.firstCall.args[0].requestBody, {
                properties: { title: 'Report' },
                sheets: [{ properties: { title: 'Data' } }, { properties: { title: 'Summary' } }]
            });
            assert.deepStrictEqual(sent(), [{
                spreadsheetId: 'new-1',
                spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/new-1/edit',
                title: 'Report',
                worksheetId: '0/Data',
                worksheets: [
                    { worksheetId: '0/Data', gid: 0, title: 'Data', index: 0 },
                    { worksheetId: '77/Summary', gid: 77, title: 'Summary', index: 1 }
                ]
            }, 'out']);
        });

        it('sends no sheets when no worksheet names are given', async function() {
            api.create.resolves({ data: { spreadsheetId: 'x', properties: { title: 'T' }, sheets: [] } });
            context.messages = { in: { content: { title: 'T' } } };
            await CreateSpreadsheet.receive(context);
            assert.deepStrictEqual(api.create.firstCall.args[0].requestBody, { properties: { title: 'T' } });
        });

        it('requires a title', async function() {
            context.messages = { in: { content: { title: '  ' } } };
            await assert.rejects(CreateSpreadsheet.receive(context), isCancel('Title'));
        });
    });

    describe('CreateWorksheet', function() {

        beforeEach(function() {
            api.batchUpdate.resolves({ data: {
                spreadsheetId: 'ss-1',
                replies: [{ addSheet: { properties: { sheetId: 42, title: 'Nov \'26', index: 1 } } }]
            } });
            api.valuesUpdate.resolves({ data: {} });
        });

        it('adds the worksheet at the given index and writes the header row', async function() {
            context.messages = { in: { content: { sheetId: 'ss-1', title: 'Nov \'26', index: 1, headers: 'Name, Email' } } };

            await CreateWorksheet.receive(context);

            assert.deepStrictEqual(api.batchUpdate.firstCall.args[0].requestBody, {
                requests: [{ addSheet: { properties: { title: 'Nov \'26', index: 1 } } }]
            });
            const header = api.valuesUpdate.firstCall.args[0];
            assert.strictEqual(header.range, '\'Nov \'\'26\'!A1');
            assert.strictEqual(header.valueInputOption, 'RAW');
            assert.deepStrictEqual(header.requestBody.values, [['Name', 'Email']]);
            assert.deepStrictEqual(sent(), [{
                spreadsheetId: 'ss-1', worksheetId: '42/Nov \'26', gid: 42, title: 'Nov \'26', index: 1
            }, 'out']);
        });

        it('writes no header row when none is given and accepts index 0', async function() {
            context.messages = { in: { content: { sheetId: 'ss-1', title: 'A', index: 0 } } };
            await CreateWorksheet.receive(context);
            assert.strictEqual(api.batchUpdate.firstCall.args[0].requestBody.requests[0].addSheet.properties.index, 0);
            assert(api.valuesUpdate.notCalled);
        });

        it('validates the inputs', async function() {
            context.messages = { in: { content: { title: 'A' } } };
            await assert.rejects(CreateWorksheet.receive(context), isCancel('Spreadsheet'));
            context.messages = { in: { content: { sheetId: 'ss-1', title: 'A', index: -1 } } };
            await assert.rejects(CreateWorksheet.receive(context), isCancel('Index'));
            assert(api.batchUpdate.notCalled);
        });
    });

    describe('ClearWorksheet', function() {

        beforeEach(function() {
            api.valuesClear.resolves({ data: { spreadsheetId: 'ss-1', clearedRange: 'Data!A2:Z1000' } });
        });

        it('clears a range of the selected worksheet', async function() {
            context.messages = { in: { content: { sheetId: 'ss-1', worksheetId: '5/Data', range: ' A2:Z ' } } };

            await ClearWorksheet.receive(context);

            assert.strictEqual(api.valuesClear.firstCall.args[0].range, '\'Data\'!A2:Z');
            assert(api.get.notCalled);
            assert.deepStrictEqual(sent(), [{ spreadsheetId: 'ss-1', clearedRange: 'Data!A2:Z1000' }, 'out']);
        });

        it('clears the whole worksheet when no range is given', async function() {
            context.messages = { in: { content: { sheetId: 'ss-1', worksheetId: '5/Data' } } };
            await ClearWorksheet.receive(context);
            assert.strictEqual(api.valuesClear.firstCall.args[0].range, '\'Data\'');
        });

        it('rejects a range that names a worksheet', async function() {
            context.messages = { in: { content: { sheetId: 'ss-1', worksheetId: '5/Data', range: 'Other!A1' } } };
            await assert.rejects(ClearWorksheet.receive(context), isCancel('Range'));
            assert(api.valuesClear.notCalled);
        });
    });

    describe('DeleteWorksheet', function() {

        it('deletes the worksheet by its sheet ID and sends an empty object', async function() {
            api.batchUpdate.resolves({ data: {} });
            context.messages = { in: { content: { sheetId: 'ss-1', worksheetId: '1534924510/Old/Tab' } } };

            await DeleteWorksheet.receive(context);

            assert.deepStrictEqual(api.batchUpdate.firstCall.args[0].requestBody, {
                requests: [{ deleteSheet: { sheetId: 1534924510 } }]
            });
            assert.deepStrictEqual(sent(), [{}, 'out']);
        });

        it('turns a 400 (for example the last worksheet) into a CancelError', async function() {
            api.batchUpdate.rejects(Object.assign(new Error('You can\'t remove all the sheets'), { code: 400 }));
            context.messages = { in: { content: { sheetId: 'ss-1', worksheetId: '0/Sheet1' } } };
            await assert.rejects(DeleteWorksheet.receive(context), isCancel('remove all the sheets'));
        });
    });

    describe('common.resolveWorksheet', function() {

        const sheets = { spreadsheets: { get: (...args) => api.get(...args) } };

        beforeEach(function() {
            api.get.resolves({ data: { sheets: [
                { properties: { sheetId: 0, title: 'Sheet1' } },
                { properties: { sheetId: 99, title: '2026' } }
            ] } });
        });

        it('reads the dropdown value without a request', async function() {
            const ws = await common.resolveWorksheet(context, sheets, {}, 'ss', '99/A/B');
            assert.deepStrictEqual(ws, { gid: 99, title: 'A/B' });
            assert(api.get.notCalled);
        });

        it('looks up a numeric sheet ID or a title', async function() {
            assert.deepStrictEqual(await common.resolveWorksheet(context, sheets, {}, 'ss', 99), { gid: 99, title: '2026' });
            assert.deepStrictEqual(await common.resolveWorksheet(context, sheets, {}, 'ss', 'Sheet1'), { gid: 0, title: 'Sheet1' });
        });

        it('fails with a CancelError when the worksheet is missing or empty', async function() {
            await assert.rejects(common.resolveWorksheet(context, sheets, {}, 'ss', 'Nope'), isCancel('not found'));
            await assert.rejects(common.resolveWorksheet(context, sheets, {}, 'ss', ''), isCancel('Worksheet is required'));
        });
    });

    describe('common.quoteSheetTitle and parseList', function() {

        it('quotes titles and doubles single quotes', function() {
            assert.strictEqual(common.quoteSheetTitle('Sheet1'), '\'Sheet1\'');
            assert.strictEqual(common.quoteSheetTitle('Bob\'s data'), '\'Bob\'\'s data\'');
        });

        it('splits comma-separated lists and arrays', function() {
            assert.deepStrictEqual(common.parseList(' a, b ,,c '), ['a', 'b', 'c']);
            assert.deepStrictEqual(common.parseList(['x ', '']), ['x']);
            assert.deepStrictEqual(common.parseList(undefined), []);
        });
    });
});
