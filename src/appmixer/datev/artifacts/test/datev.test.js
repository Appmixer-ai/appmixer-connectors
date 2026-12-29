'use strict';

const assert = require('assert');

const lib = require('../../lib');
const auth = require('../../auth');
const GetClient = require('../../core/GetClient/GetClient');
const FindDocumentTypes = require('../../core/FindDocumentTypes/FindDocumentTypes');
const CreateDocument = require('../../core/CreateDocument/CreateDocument');
const CreateBookingBatchFile = require('../../core/CreateBookingBatchFile/CreateBookingBatchFile');
const ImportBookingFile = require('../../core/ImportBookingFile/ImportBookingFile');
const FindBookingFileImports = require('../../core/FindBookingFileImports/FindBookingFileImports');
const FindFiscalYears = require('../../core/FindFiscalYears/FindFiscalYears');
const GetFiscalYear = require('../../core/GetFiscalYear/GetFiscalYear');
const FindGeneralLedgerAccounts = require('../../core/FindGeneralLedgerAccounts/FindGeneralLedgerAccounts');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');

class CancelError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CancelError';
    }
}

const SANDBOX_CLIENTS = 'https://accounting-clients.api.datev.de/platform-sandbox/v2';
const SANDBOX_EXTF = 'https://accounting-extf-files.api.datev.de/platform-sandbox/v3';
const SANDBOX_EXCHANGE = 'https://accounting-data-exchange.api.datev.de/platform-sandbox/v1';

const httpError = (status, data) => {
    const err = new Error('Request failed with status code ' + status);
    err.response = { status, data };
    return err;
};

// A response of an Error makes httpRequest reject with it.
const createContext = ({ content = {}, properties = {}, responses = [], auth: authData, files = {}, timeout } = {}) => {

    const context = {
        auth: authData || { accessToken: 'token-1', clientId: 'app-client', consultantNumber: '455148', clientNumber: '1' },
        config: { environment: 'sandbox' },
        properties,
        componentId: 'component-1',
        messages: timeout ? { timeout: { content: timeout } } : { in: { content } },
        CancelError,
        requests: [],
        sent: [],
        timeouts: [],
        saved: [],
        cache: {},
        async httpRequest(options) {
            this.requests.push(options);
            const next = responses.length ? responses.shift() : { data: {} };
            if (next instanceof Error) {
                throw next;
            }
            return { status: 200, headers: {}, ...next };
        },
        async sendJson(data, port) {
            this.sent.push({ data, port });
        },
        async setTimeout(payload, ms) {
            this.timeouts.push({ payload, ms });
        },
        async getFileInfo(fileId) {
            return files[fileId] && files[fileId].info;
        },
        async loadFile(fileId) {
            return files[fileId].content;
        },
        async saveFileStream(name, content) {
            this.saved.push({ name, content });
            return { fileId: 'file-' + this.saved.length };
        },
        async log() {},
        async lock() {
            return { unlock() {} };
        },
        staticCache: {
            get: async key => context.cache[key],
            set: async (key, value) => {
                context.cache[key] = value;
            }
        }
    };
    return context;
};

describe('appmixer.datev', () => {

    describe('lib', () => {

        it('refuses consultant and client numbers outside the DATEV patterns', () => {

            for (const [consultantNumber, clientNumber] of [['045514', '1'], ['123', '1'], ['455148', '0'], ['455148', '123456'], ['455148/x', '1']]) {
                assert.throws(() => lib.clientIdentity({ auth: { consultantNumber, clientNumber } }));
            }
            assert.strictEqual(lib.clientIdentity({ auth: { consultantNumber: '455148', clientNumber: '1' } }).clientId, '455148-1');
        });

        it('switches hosts and API paths with the configured environment', () => {

            assert.strictEqual(lib.apiBase({ config: {} }, 'extf'), 'https://accounting-extf-files.api.datev.de/platform/v3');
            assert.strictEqual(lib.apiBase({ config: { environment: 'sandbox' } }, 'exchange'), SANDBOX_EXCHANGE);
            assert.strictEqual(lib.environment({ config: { environment: 'sandbox' } }).tokenUrl, 'https://sandbox-api.datev.de/token');
            assert.throws(() => lib.environment({ config: { environment: 'staging' } }), /unknown environment/);
        });

        it('parses NDJSON answers', () => {

            assert.deepStrictEqual(lib.parseNdjson('20220101\n20230101\n'), [20220101, 20230101]);
            assert.deepStrictEqual(lib.parseNdjson('{"a":1}\r\n{"a":2}'), [{ a: 1 }, { a: 2 }]);
            assert.deepStrictEqual(lib.parseNdjson('[20230101]'), [20230101]);
            assert.deepStrictEqual(lib.parseNdjson({ accountLength: 4 }), [{ accountLength: 4 }]);
            assert.deepStrictEqual(lib.parseNdjson(''), []);
        });

        it('pins MakeApiCall URLs to the DATEV API hosts', () => {

            const context = createContext();
            assert.strictEqual(lib.resolveApiUrl(context, '/accounting-clients/v2/clients/{clientId}'), SANDBOX_CLIENTS + '/clients/455148-1');
            assert.strictEqual(lib.resolveApiUrl(context, SANDBOX_EXTF + '/clients/455148-1/extf-files/jobs'), SANDBOX_EXTF + '/clients/455148-1/extf-files/jobs');
            for (const url of ['https://evil.example/x', '//evil.example/x', 'https://accounting-clients.api.datev.de.evil.example/x',
                'https://user:pass@accounting-clients.api.datev.de/x', '/evil/v1/x', 'https://api.datev.de/token']) {
                assert.throws(() => lib.resolveApiUrl(context, url), CancelError, url);
            }
        });
    });

    describe('auth', () => {

        const authContext = (extra = {}) => ({
            ...createContext(),
            auth: undefined,
            clientId: 'app-client',
            clientSecret: 'app-secret',
            ticket: 'ticket-0123456789-abcdefghij',
            callbackUrl: 'https://api.example.com/auth/datev/callback',
            scope: ['openid', 'datev:accounting:extf-files-import'],
            consultantNumber: '455148',
            clientNumber: '1',
            accessToken: 'token-1',
            ...extra
        });

        it('builds the authorize URL with PKCE S256, nonce, state and the client-dataset scope', () => {

            const url = auth.definition.authUrl(authContext());
            assert.ok(url.startsWith('https://login.datev.de/openidsandbox/authorize?'));
            assert.match(url, /code_challenge_method=S256/);
            assert.match(url, /&code_challenge=[A-Za-z0-9_-]{43}&/);
            assert.match(url, /&nonce=[0-9a-f]{64}&/);
            assert.match(url, /&state=ticket-0123456789-abcdefghij/);
            assert.match(url, /offline_access/);
            assert.match(url, /datev%3Aaccounting%3Aextf-files-import/);
            assert.match(url, /datev%3Aiam%3Aclient%3A\{\{consultantNumber\}\}-\{\{clientNumber\}\}/);
        });

        it('exchanges the code with Basic authorization and the PKCE verifier of the authorize URL', async () => {

            const context = authContext();
            context.httpRequest = async function(options) {
                this.requests.push(options);
                return { data: { access_token: 'a', refresh_token: 'r', expires_in: 900 } };
            };
            const tokens = await auth.definition.requestAccessToken(context);
            const [request] = context.requests;
            assert.strictEqual(request.url, 'https://sandbox-api.datev.de/token');
            assert.strictEqual(request.headers.Authorization, 'Basic ' + Buffer.from('app-client:app-secret').toString('base64'));
            const body = new URLSearchParams(request.data);
            assert.strictEqual(body.get('grant_type'), 'authorization_code');
            const verifier = body.get('code_verifier');
            assert.strictEqual(verifier.length, 43);
            const challenge = require('crypto').createHash('sha256').update(verifier).digest('base64')
                .replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
            assert.ok(auth.definition.authUrl(context).includes('code_challenge=' + challenge + '&'));
            assert.strictEqual(tokens.refreshToken, 'r');
            assert.ok(tokens.accessTokenExpDate instanceof Date);
        });

        it('refuses invalid consultant or client numbers before any request', async () => {

            const context = authContext({ consultantNumber: 'evil.example/' });
            await assert.rejects(() => auth.definition.requestAccessToken(context), /consultant number/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('stores the new single-use refresh token and asks for a new login on invalid_grant', async () => {

            const context = authContext({ refreshToken: 'old', InvalidTokenError: class extends Error {} });
            context.httpRequest = async () => ({ data: { access_token: 'a2', refresh_token: 'new', expires_in: 900 } });
            assert.strictEqual((await auth.definition.refreshAccessToken(context)).refreshToken, 'new');

            context.httpRequest = async () => {
                throw httpError(400, { error: 'invalid_grant' });
            };
            await assert.rejects(() => auth.definition.refreshAccessToken(context), context.InvalidTokenError);
        });

        it('connects only when GET /clients confirms the client and a data service', async () => {

            const context = authContext();
            const answers = [
                { data: { name: 'Max Muster' } },
                { data: { id: '455148-1', name: 'Muster GmbH 1', services: [{ name: 'Buchungsdatenservice' }] } }
            ];
            context.httpRequest = async function(options) {
                this.requests.push(options);
                return answers.shift();
            };
            const profile = await auth.definition.requestProfileInfo(context);
            assert.strictEqual(context.requests[1].url, SANDBOX_CLIENTS + '/clients/455148-1');
            assert.strictEqual(context.requests[1].headers['X-DATEV-Client-Id'], 'app-client');
            assert.strictEqual(auth.definition.accountNameFromProfileInfo({ profileInfo: profile }), 'Muster GmbH 1 (455148-1)');
            assert.strictEqual(profile.name, 'Max Muster');

            const noServices = authContext();
            const second = [{ data: {} }, { data: { id: '455148-3', services: [] } }];
            noServices.httpRequest = async () => second.shift();
            await assert.rejects(() => auth.definition.requestProfileInfo(noServices), /No DATEV data service/);

            const denied = authContext();
            const third = [{ data: {} }, httpError(403, { title: 'Forbidden' })];
            denied.httpRequest = async () => {
                const next = third.shift();
                if (next instanceof Error) {
                    throw next;
                }
                return next;
            };
            await assert.rejects(() => auth.definition.requestProfileInfo(denied), /did not confirm access/);
        });
    });

    describe('components', () => {

        it('GetClient derives the data service flags', async () => {

            const context = createContext({ responses: [{ data: {
                id: '455148-1', name: 'Muster GmbH 1', consultant_number: 455148, client_number: 1,
                services: [
                    { name: 'Belegbilderservice', scopes: ['accounting:documents'] },
                    { name: 'Export', scopes: ['datev:accounting:exchange'] }
                ]
            } }] });
            await GetClient.receive(context);
            assert.strictEqual(context.requests[0].url, SANDBOX_CLIENTS + '/clients/455148-1');
            assert.strictEqual(context.sent[0].data.hasBelegbilderservice, true);
            assert.strictEqual(context.sent[0].data.hasBuchungsdatenservice, false);
            assert.strictEqual(context.sent[0].data.hasDatenserviceExport, true);
        });

        it('FindDocumentTypes filters by category and name, and reports notFound', async () => {

            const types = [
                { name: 'Rechnungseingang', category: 'invoices_received' },
                { name: 'Rechnungsausgang', category: 'outgoing_invoices' },
                { name: 'Kasse', category: 'other_documents' }
            ];
            const context = createContext({ content: { category: 'outgoing_invoices', name: 'rechnung', outputType: 'array' }, responses: [{ data: types }] });
            await FindDocumentTypes.receive(context);
            assert.deepStrictEqual(context.sent[0].data, { result: [types[1]], count: 1 });

            const none = createContext({ content: { name: 'Lohn', outputType: 'array' }, responses: [{ data: types }] });
            await FindDocumentTypes.receive(none);
            assert.strictEqual(none.sent[0].port, 'notFound');
        });

        it('CreateDocument uploads one multipart file with metadata under the given GUID', async () => {

            const guid = '07b94406-666b-4b3a-acdc-c8e783dcd7cd';
            const context = createContext({
                content: { fileId: 'f1', documentId: guid, documentType: 'Rechnungseingang', note: 'Invoice 1001' },
                files: { f1: { info: { filename: 'invoice.pdf', length: 9 }, content: Buffer.from('%PDF-1.4\n') } },
                responses: [{ status: 201, data: { id: guid, document_type: 'Rechnungseingang', files: [] } }]
            });
            await CreateDocument.receive(context);
            const [request] = context.requests;
            assert.strictEqual(request.method, 'PUT');
            assert.strictEqual(request.url, 'https://accounting-documents.api.datev.de/platform-sandbox/v2/clients/455148-1/documents/' + guid);
            const body = request.data.toString('utf8');
            assert.match(request.headers['Content-Type'], /^multipart\/form-data; boundary=/);
            assert.match(body, /name="file"; filename="invoice.pdf"\r\nContent-Type: application\/pdf/);
            assert.ok(body.includes('name="metadata"\r\nContent-Type: application/json\r\n\r\n'
                + '{"document_type":"Rechnungseingang","note":"Invoice 1001"}'));
            assert.strictEqual(context.sent[0].data.id, guid);
        });

        it('CreateDocument refuses partial filing data, ZIP files and reports a duplicate GUID', async () => {

            const files = {
                f1: { info: { filename: 'a.pdf', length: 3 }, content: Buffer.from('pdf') },
                z: { info: { filename: 'a.zip', length: 3 }, content: Buffer.from('zip') }
            };
            await assert.rejects(() => CreateDocument.receive(createContext({ content: { fileId: 'f1', category: 'X' }, files })), /together/);
            await assert.rejects(() => CreateDocument.receive(createContext({ content: { fileId: 'z' }, files })), /ZIP/);
            await assert.rejects(() => CreateDocument.receive(createContext({ content: { fileId: 'f1', documentId: 'nope' }, files })), /GUID/);
            const duplicate = createContext({ content: { fileId: 'f1' }, files, responses: [httpError(409, { title: 'Conflict' })] });
            await assert.rejects(() => CreateDocument.receive(duplicate), /already exists/);
        });

        it('CreateBookingBatchFile writes an EXTF Buchungsstapel', async () => {

            const context = createContext({ content: {
                bookings: JSON.stringify([
                    { amount: 119, debitCredit: 's', account: '1200', contraAccount: '8400', documentDate: '2023-03-05', documentNumber: 'RE-1001', postingText: 'Night "audit"' },
                    { amount: '24,95', debitCredit: 'H', account: 1200, contraAccount: 4940, buKey: '9', documentDate: '2023-03-31', documentLink: '07b94406-666b-4b3a-acdc-c8e783dcd7cd', costCenter1: 'FO' }
                ]),
                fiscalYearStart: '20230101',
                accountLength: 4,
                chartOfAccounts: '3'
            } });
            await CreateBookingBatchFile.receive(context);
            const [file] = context.saved;
            assert.strictEqual(file.name, 'EXTF_Buchungsstapel_20230305_20230331.csv');
            const text = file.content.toString('utf8');
            assert.ok(text.startsWith('\uFEFF"EXTF";700;21;"Buchungsstapel";13;'));
            const lines = text.slice(1).split('\r\n');
            const header = lines[0].split(';');
            assert.strictEqual(header.length, 31);
            assert.deepStrictEqual(header.slice(10, 17), ['455148', '1', '20230101', '4', '20230305', '20230331', '"Buchungsstapel"']);
            assert.strictEqual(header[26], '"03"');
            assert.strictEqual(lines[1].split(';').length, 125);
            const first = lines[2].split(';');
            assert.strictEqual(first.length, 125);
            assert.deepStrictEqual(first.slice(0, 2), ['119,00', '"S"']);
            assert.deepStrictEqual([first[6], first[7], first[9], first[10], first[13]], ['1200', '8400', '0503', '"RE-1001"', '"Night ""audit"""']);
            const second = lines[3].split(';');
            assert.deepStrictEqual([second[0], second[1], second[8], second[9], second[36]], ['24,95', '"H"', '"9"', '3103', '"FO"']);
            assert.strictEqual(second[19], '"BEDI ""07b94406-666b-4b3a-acdc-c8e783dcd7cd"""');
            assert.strictEqual(lines[4], '');
            assert.deepStrictEqual(context.sent[0].data, {
                fileId: 'file-1', fileName: 'EXTF_Buchungsstapel_20230305_20230331.csv', numberOfRecords: 2,
                dateFrom: '2023-03-05', dateTo: '2023-03-31', fiscalYearStart: '2023-01-01'
            });
        });

        it('CreateBookingBatchFile refuses bookings it cannot write correctly', async () => {

            const run = (bookings, extra = {}) => CreateBookingBatchFile.receive(createContext({
                content: { bookings: JSON.stringify(bookings), fiscalYearStart: '2023-01-01', accountLength: 4, ...extra }
            }));
            const ok = { amount: 1, debitCredit: 'S', account: '1200', contraAccount: '8400', documentDate: '2023-03-05' };
            await assert.rejects(() => run([{ ...ok, amount: -1 }]), /positive/);
            await assert.rejects(() => run([{ ...ok, debitCredit: 'X' }]), /debitCredit/);
            await assert.rejects(() => run([{ ...ok, documentDate: '2024-01-05' }]), /fiscal year/);
            await assert.rejects(() => run([ok], { dateFrom: '2023-03-10', dateTo: '2023-03-31' }), /outside the batch period/);
            await assert.rejects(() => run([{ ...ok, documentNumber: 'RE 1001' }]), /documentNumber/);
            await assert.rejects(() => run([ok], { accountLength: 9 }), /Account Length/);
            await assert.rejects(() => run([ok], { label: 'x'.repeat(31) }), /Label/);
        });

        it('ImportBookingFile uploads the file and checks the job no sooner than a minute later', async () => {

            const context = createContext({
                content: { fileId: 'f1', referenceId: 'night-audit-1' },
                files: { f1: { info: { filename: 'EXTF_Batch.csv', length: 4 }, content: Buffer.from('EXTF') } },
                responses: [{ status: 202, headers: { location: '/clients/455148-1/extf-files/jobs/job-1', 'retry-after': '5' }, data: '' }]
            });
            await ImportBookingFile.receive(context);
            const [request] = context.requests;
            assert.strictEqual(request.url, SANDBOX_EXTF + '/clients/455148-1/extf-files/import');
            assert.strictEqual(request.headers.Filename, 'EXTF_Batch.csv');
            assert.strictEqual(request.headers['Reference-Id'], 'night-audit-1');
            assert.strictEqual(request.headers['Content-Type'], 'application/octet-stream');
            assert.strictEqual(context.timeouts[0].ms, 60000);
            assert.strictEqual(context.timeouts[0].payload.jobId, 'job-1');

            const done = createContext({ timeout: context.timeouts[0].payload, responses: [{ data: { id: 'job-1', result: 'succeeded', number_of_accounting_records: 2 } }] });
            await ImportBookingFile.receive(done);
            assert.strictEqual(done.requests[0].url, SANDBOX_EXTF + '/clients/455148-1/extf-files/jobs/job-1');
            assert.strictEqual(done.sent[0].data.result, 'succeeded');
            assert.strictEqual(done.sent[0].data.fileId, 'f1');

            const pending = createContext({ timeout: context.timeouts[0].payload, responses: [{ data: { id: 'job-1', result: 'pending' } }] });
            await ImportBookingFile.receive(pending);
            assert.strictEqual(pending.timeouts.length, 1);

            const failed = createContext({ timeout: context.timeouts[0].payload, responses: [{ data: {
                id: 'job-1', result: 'failed', filename: 'EXTF_Batch.csv',
                validation_details: { type: 'http://www.datev.de/hilfe/1008834', title: 'Invalid EXTF-header', affected_elements: [{ name: 'Beraternummer', reason: 'does not match' }] }
            } }] });
            await assert.rejects(() => ImportBookingFile.receive(failed), err => err instanceof CancelError
                && /Invalid EXTF-header/.test(err.message) && /Beraternummer does not match/.test(err.message)
                && /hilfe\/1008834/.test(err.message));
        });

        it('ImportBookingFile refuses a wrong file name and a job URL on another host', async () => {

            const files = { f1: { info: { filename: 'batch.csv', length: 4 }, content: Buffer.from('EXTF') } };
            const context = createContext({ content: { fileId: 'f1' }, files });
            await assert.rejects(() => ImportBookingFile.receive(context), /EXTF_/);
            assert.strictEqual(context.requests.length, 0);
            assert.throws(() => ImportBookingFile.jobUrl(createContext(), 'https://evil.example/jobs/1'), /unexpected host/);
        });

        it('FindBookingFileImports reads one page of 100 and filters by reference ID', async () => {

            const jobs = [{ id: 'a', result: 'succeeded', reference_id: 'r1' }, { id: 'b', result: 'failed', reference_id: 'r2' }];
            const context = createContext({ content: { referenceId: 'r2', outputType: 'first' }, responses: [{ data: jobs }] });
            await FindBookingFileImports.receive(context);
            assert.deepStrictEqual(context.requests[0].params, { top: 100 });
            assert.strictEqual(context.sent[0].data.id, 'b');
        });

        it('FindFiscalYears and GetFiscalYear read NDJSON from the data exchange API', async () => {

            const years = createContext({ content: { fromYear: 2023, outputType: 'array' }, responses: [{ data: '20220101\n20230101\n' }] });
            await FindFiscalYears.receive(years);
            assert.strictEqual(years.requests[0].url, SANDBOX_EXCHANGE + '/clients/455148-1/fiscal-years');
            assert.deepStrictEqual(years.sent[0].data, { result: [{ id: '20230101', yearBegin: '2023-01-01' }], count: 1 });

            const year = createContext({ content: { fiscalYearId: '20230101' }, responses: [{ data: '{"accountLength":4,"yearBegin":"2023-01-01"}\n' }] });
            await GetFiscalYear.receive(year);
            assert.deepStrictEqual(year.sent[0].data, { id: '20230101', accountLength: 4, yearBegin: '2023-01-01' });

            await assert.rejects(() => GetFiscalYear.receive(createContext({ content: { fiscalYearId: '2023' } })), /yyyymmdd/);
        });

        it('FindGeneralLedgerAccounts matches account number prefixes and passes the toggles', async () => {

            const accounts = '{"accountNumber":12000000,"caption":"Bank"}\n{"accountNumber":84000000,"caption":"Erlöse 19 % USt"}';
            const context = createContext({
                content: { fiscalYearId: '20230101', accountNumber: '84', onlyBooked: true, outputType: 'array' },
                responses: [{ data: accounts }]
            });
            await FindGeneralLedgerAccounts.receive(context);
            assert.deepStrictEqual(context.requests[0].params, { onlyBooked: true });
            assert.deepStrictEqual(context.sent[0].data.result.map(a => a.accountNumber), [84000000]);
        });

        it('MakeApiCall sends the token only to DATEV API hosts', async () => {

            const context = createContext({
                content: { url: '/accounting-clients/v2/clients/{clientId}', method: 'GET', headers: '{"X-Test":"1"}' },
                responses: [{ data: { id: '455148-1' }, headers: { 'content-type': 'application/json' } }]
            });
            await MakeApiCall.receive(context);
            assert.strictEqual(context.requests[0].url, SANDBOX_CLIENTS + '/clients/455148-1');
            assert.strictEqual(context.requests[0].headers['X-Test'], '1');
            assert.strictEqual(context.requests[0].headers['X-DATEV-Client-Id'], 'app-client');
            assert.strictEqual(context.sent[0].data.body.id, '455148-1');

            const evil = createContext({ content: { url: 'https://evil.example/x', method: 'GET' } });
            await assert.rejects(() => MakeApiCall.receive(evil), CancelError);
            assert.strictEqual(evil.requests.length, 0);
        });
    });
});
