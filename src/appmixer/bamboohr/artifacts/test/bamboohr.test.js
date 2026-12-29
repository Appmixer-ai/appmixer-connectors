'use strict';

const assert = require('assert');
const crypto = require('crypto');

const lib = require('../../lib');
const auth = require('../../auth');
const FindEmployees = require('../../core/FindEmployees/FindEmployees');
const GetEmployee = require('../../core/GetEmployee/GetEmployee');
const CreateEmployee = require('../../core/CreateEmployee/CreateEmployee');
const UpdateEmployee = require('../../core/UpdateEmployee/UpdateEmployee');
const AddEmployeeTableRow = require('../../core/AddEmployeeTableRow/AddEmployeeTableRow');
const GetEmployeeTableRows = require('../../core/GetEmployeeTableRows/GetEmployeeTableRows');
const FindTimeOffRequests = require('../../core/FindTimeOffRequests/FindTimeOffRequests');
const CreateTimeOffRequest = require('../../core/CreateTimeOffRequest/CreateTimeOffRequest');
const ApproveTimeOffRequest = require('../../core/ApproveTimeOffRequest/ApproveTimeOffRequest');
const FindEmployeeFiles = require('../../core/FindEmployeeFiles/FindEmployeeFiles');
const FindWhosOut = require('../../core/FindWhosOut/FindWhosOut');
const QueryEmployeeDataset = require('../../core/QueryEmployeeDataset/QueryEmployeeDataset');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const EmployeeCreated = require('../../core/EmployeeCreated/EmployeeCreated');
const EmployeeUpdated = require('../../core/EmployeeUpdated/EmployeeUpdated');
const EmployeeChanged = require('../../core/EmployeeChanged/EmployeeChanged');
const NewTimeOffRequest = require('../../core/NewTimeOffRequest/NewTimeOffRequest');
const TimeOffRequestStatusChanged = require('../../core/TimeOffRequestStatusChanged/TimeOffRequestStatusChanged');
const ListTimeOffTypes = require('../../core/ListTimeOffTypes/ListTimeOffTypes');
const ListEmployees = require('../../core/ListEmployees/ListEmployees');
const fs = require('fs');
const path = require('path');

class CancelError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CancelError';
    }
}

const ORIGIN = 'https://acme.bamboohr.com';

const httpError = (status, headers = {}, data) => {
    const err = new Error(`Request failed with status code ${status}`);
    err.response = { status, headers, data };
    return err;
};

// A response of an Error makes httpRequest reject with it.
const createContext = ({ content = {}, properties = {}, state, responses = [], webhook } = {}) => {

    const context = {
        auth: { companyDomain: 'acme', accessToken: 'token-1234567890', refreshToken: 'refresh-1' },
        config: {},
        properties,
        componentId: 'component-1',
        flowDescriptor: { 'component-1': { label: 'Find' } },
        messages: webhook ? { webhook: { content: webhook } } : { in: { content } },
        CancelError,
        requests: [],
        sent: [],
        responded: [],
        cache: {},
        savedState: state,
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
        async response(body, status) {
            this.responded.push({ body, status: status || 200 });
        },
        async log() {},
        async lock() {
            return { unlock() {} };
        },
        async loadState() {
            return this.savedState;
        },
        async saveState(value) {
            this.savedState = value;
        },
        getWebhookUrl() {
            return 'https://api.appmixer.test/flows/1/components/component-1';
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

const sign = (key, body, timestamp) => crypto.createHmac('sha256', key).update(body + timestamp).digest('hex');

describe('bamboohr', function() {

    describe('lib.serviceOrigin', function() {

        it('accepts a subdomain or the full BambooHR host', function() {
            assert.strictEqual(lib.serviceOrigin('acme'), ORIGIN);
            assert.strictEqual(lib.serviceOrigin('Acme-Inc.bamboohr.com'), 'https://acme-inc.bamboohr.com');
        });

        it('refuses anything that would move the API key to another host', function() {
            for (const value of ['evil.example/x?', 'acme.evil.com', 'acme@evil.com', '', undefined, 'https://acme.bamboohr.com']) {
                assert.throws(() => lib.serviceOrigin(value), /Invalid BambooHR company domain/);
            }
        });
    });

    describe('lib.request', function() {

        it('sends the Bearer access token and Accept: application/json', async function() {
            const context = createContext({ responses: [{ data: { ok: true } }] });
            await lib.request(context, { path: '/api/v1/meta/fields' });
            const [req] = context.requests;
            assert.strictEqual(req.url, ORIGIN + '/api/v1/meta/fields');
            assert.strictEqual(req.headers.Authorization, 'Bearer token-1234567890');
            assert.strictEqual(req.headers.Accept, 'application/json');
        });

        it('turns a 400 into a CancelError with the X-BambooHR-Error-Message header', async function() {
            const context = createContext({ responses: [httpError(400, { 'x-bamboohr-error-message': 'Invalid field: foo' })] });
            await assert.rejects(lib.request(context, { path: '/x' }), err => err instanceof CancelError && /400: Invalid field: foo/.test(err.message));
        });

        it('retries a 429 after Retry-After', async function() {
            const context = createContext({ responses: [httpError(429, { 'retry-after': '0' }), { data: [1] }] });
            const response = await lib.request(context, { path: '/x' });
            assert.deepStrictEqual(response.data, [1]);
            assert.strictEqual(context.requests.length, 2);
        });

        it('rethrows a 500 for the engine to retry', async function() {
            const context = createContext({ responses: [httpError(500)] });
            await assert.rejects(lib.request(context, { path: '/x' }), err => !(err instanceof CancelError));
        });
    });

    describe('auth', function() {

        const oauthContext = (responses, extra = {}) => ({
            companyDomain: 'acme',
            clientId: 'client-1',
            clientSecret: 'secret-1',
            callbackUrl: 'https://api.example.com/auth/bamboohr/callback',
            ticket: 'ticket-1',
            scope: auth.definition.scope,
            accessToken: 'token-1',
            requests: [],
            CancelError,
            InvalidTokenError: class InvalidTokenError extends Error {},
            async httpRequest(options) {
                this.requests.push(options);
                const next = responses.shift();
                if (next instanceof Error) {
                    throw next;
                }
                return next;
            },
            ...extra
        });

        it('builds the per-company authorize URL with "+" separated scopes', function() {
            const url = auth.definition.authUrl(oauthContext([]));
            assert.ok(url.startsWith('https://{{companyDomain}}.bamboohr.com/authorize.php?request=authorize&response_type=code'));
            assert.ok(url.includes('&client_id=client-1'));
            assert.ok(url.includes('&state=ticket-1'));
            assert.ok(url.includes('&redirect_uri=' + encodeURIComponent('https://api.example.com/auth/bamboohr/callback')));
            assert.ok(url.includes('&scope=openid+offline_access+public.user+company%3Ainfo+employee+'));
        });

        it('exchanges the code at the company token endpoint', async function() {
            const context = oauthContext([{ data: { access_token: 'a', refresh_token: 'r', expires_in: 3600 } }], { authorizationCode: 'code-1' });
            const tokens = await auth.definition.requestAccessToken(context);
            const [req] = context.requests;
            assert.strictEqual(req.url, ORIGIN + '/token.php?request=token');
            assert.strictEqual(req.data.grant_type, 'authorization_code');
            assert.strictEqual(req.data.code, 'code-1');
            assert.strictEqual(req.data.client_secret, 'secret-1');
            assert.strictEqual(tokens.accessToken, 'a');
            assert.strictEqual(tokens.refreshToken, 'r');
            assert.ok(tokens.accessTokenExpDate > new Date(Date.now() + 50 * 60 * 1000));
        });

        it('refuses a company domain that is not a BambooHR host before the secret leaves', async function() {
            const context = oauthContext([], { companyDomain: 'evil.example/x?', authorizationCode: 'c' });
            await assert.rejects(auth.definition.requestAccessToken(context), /Invalid BambooHR company domain/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('refreshes and keeps the refresh token when none comes back', async function() {
            const context = oauthContext([{ data: { access_token: 'b', expires_in: 3600 } }], { refreshToken: 'r-1' });
            const tokens = await auth.definition.refreshAccessToken(context);
            assert.strictEqual(context.requests[0].data.grant_type, 'refresh_token');
            assert.strictEqual(context.requests[0].data.refresh_token, 'r-1');
            assert.strictEqual(tokens.refreshToken, 'r-1');
        });

        it('asks to reconnect when the refresh token is rejected', async function() {
            const context = oauthContext([httpError(400)], { refreshToken: 'r-1' });
            await assert.rejects(
                auth.definition.refreshAccessToken(context),
                err => err instanceof context.InvalidTokenError
            );
        });

        it('names the account by the connected user and company', async function() {
            const context = oauthContext([{ data: { name: 'Acme Inc.' } }, { data: { firstName: 'Ava', lastName: 'Nguyen' } }]);
            const profile = await auth.definition.requestProfileInfo(context);
            assert.strictEqual(profile.name, 'Ava Nguyen (Acme Inc.)');
            assert.strictEqual(context.requests[1].headers.Authorization, 'Bearer token-1');
        });

        it('falls back to the host for a user without an employee record', async function() {
            const context = oauthContext([httpError(403), { data: { id: '0' } }]);
            const profile = await auth.definition.requestProfileInfo(context);
            assert.strictEqual(profile.name, 'acme.bamboohr.com');
        });
    });

    describe('FindEmployees', function() {

        it('maps filters and sends the array output', async function() {
            const context = createContext({
                content: { lastName: 'Ngu', status: 'active', employeeIds: '1, 2', sort: '-employeeId', outputType: 'array' },
                responses: [{ data: { data: [{ employeeId: '1', firstName: 'Ava', preferredName: null }] } }]
            });
            await FindEmployees.receive(context);
            const { params } = context.requests[0];
            assert.strictEqual(params['filter[lastName]'], 'Ngu');
            assert.strictEqual(params['filter[status]'], 'active');
            assert.strictEqual(params['filter[ids]'], '1,2');
            assert.strictEqual(params['page[limit]'], 2500);
            assert.deepStrictEqual(context.sent, [{ data: { result: [{ employeeId: '1', firstName: 'Ava' }], count: 1 }, port: 'out' }]);
        });

        it('sends notFound when nothing matches', async function() {
            const context = createContext({ content: { outputType: 'array' }, responses: [{ data: { data: [] } }] });
            await FindEmployees.receive(context);
            assert.strictEqual(context.sent[0].port, 'notFound');
        });

        it('rejects a non-numeric ID before any request', async function() {
            const context = createContext({ content: { employeeIds: '1,../x' } });
            await assert.rejects(FindEmployees.receive(context), CancelError);
            assert.strictEqual(context.requests.length, 0);
        });
    });

    describe('employees', function() {

        it('GetEmployee reads the default fields', async function() {
            const context = createContext({ content: { employeeId: '0' }, responses: [{ data: { id: '5', firstName: 'Ava', hireDate: null } }] });
            await GetEmployee.receive(context);
            assert.strictEqual(context.requests[0].url, ORIGIN + '/api/v1/employees/0');
            assert.ok(context.requests[0].params.fields.split(',').includes('workEmail'));
            assert.deepStrictEqual(context.sent[0].data, { id: '5', firstName: 'Ava' });
        });

        it('CreateEmployee takes the ID from the Location header and reads the employee back', async function() {
            const context = createContext({
                content: { firstName: 'Ava', lastName: 'Nguyen', hireDate: '2026-12-01T10:00:00Z', additionalFields: '{"preferredName":"Avi","firstName":"X"}' },
                responses: [{ status: 201, data: '', headers: { location: ORIGIN + '/api/v1/employees/77' } }, { data: { id: '77', firstName: 'Ava' } }]
            });
            await CreateEmployee.receive(context);
            assert.deepStrictEqual(context.requests[0].data, { preferredName: 'Avi', firstName: 'Ava', lastName: 'Nguyen', hireDate: '2026-12-01' });
            assert.strictEqual(context.requests[1].url, ORIGIN + '/api/v1/employees/77');
            assert.strictEqual(context.sent[0].data.id, '77');
        });

        it('UpdateEmployee refuses an empty update', async function() {
            const context = createContext({ content: { employeeId: '7' } });
            await assert.rejects(UpdateEmployee.receive(context), /at least one field/);
        });

        it('AddEmployeeTableRow posts to v1.1 and checks the table name', async function() {
            const context = createContext({ content: { employeeId: '7', table: 'jobInfo', rowFields: '{"date":"2026-12-01"}' } });
            await AddEmployeeTableRow.receive(context);
            assert.strictEqual(context.requests[0].url, ORIGIN + '/api/v1_1/employees/7/tables/jobInfo');
            const bad = createContext({ content: { employeeId: '7', table: '../meta', rowFields: '{"a":1}' } });
            await assert.rejects(AddEmployeeTableRow.receive(bad), CancelError);
        });

        it('GetEmployeeTableRows returns rows and count', async function() {
            const context = createContext({ content: { employeeId: '7', table: 'jobInfo' }, responses: [{ data: [{ id: '1', employeeId: '7' }] }] });
            await GetEmployeeTableRows.receive(context);
            assert.deepStrictEqual(context.sent[0].data, { rows: [{ id: '1', employeeId: '7' }], count: 1 });
        });
    });

    describe('time off', function() {

        it('FindTimeOffRequests needs a date range or Updated Since', async function() {
            const context = createContext({ content: { outputType: 'array' } });
            await assert.rejects(FindTimeOffRequests.receive(context), /Start Date and End Date, or Updated Since/);
        });

        it('FindTimeOffRequests maps statuses and types', async function() {
            const context = createContext({
                content: { start: '2026-12-01', end: '2026-12-31', statuses: ['approved', 'requested'], timeOffTypeIds: '78', outputType: 'array' },
                responses: [{ data: [{ id: '1', employeeId: '7', status: { status: 'approved' }, type: { id: '78', name: 'Vacation' }, notes: [] }] }]
            });
            await FindTimeOffRequests.receive(context);
            assert.deepStrictEqual(context.requests[0].params, { start: '2026-12-01', end: '2026-12-31', status: 'approved,requested', type: '78', action: 'view' });
            assert.strictEqual(context.sent[0].data.count, 1);
        });

        it('CreateTimeOffRequest sends notes and returns the request with string IDs', async function() {
            const context = createContext({
                content: { employeeId: '7', timeOffTypeId: '78', start: '2026-12-21', end: '2026-12-22', amount: 2, employeeNote: 'Trip' },
                responses: [{ status: 201, data: { id: 9, employeeId: 7, start: '2026-12-21', end: '2026-12-22', status: { status: 'requested', lastChangedByUserId: 3 }, type: { id: 78, name: 'Vacation' } } }]
            });
            await CreateTimeOffRequest.receive(context);
            const req = context.requests[0];
            assert.strictEqual(req.method, 'PUT');
            assert.strictEqual(req.url, ORIGIN + '/api/v1/employees/7/time_off/request');
            assert.deepStrictEqual(req.data, { status: 'requested', start: '2026-12-21', end: '2026-12-22', timeOffTypeId: '78', amount: 2, notes: [{ from: 'employee', note: 'Trip' }] });
            assert.strictEqual(context.sent[0].data.id, '9');
            assert.strictEqual(context.sent[0].data.type.id, '78');
            assert.strictEqual(context.sent[0].data.status.lastChangedByUserId, '3');
        });

        it('ApproveTimeOffRequest posts the approval', async function() {
            const context = createContext({ content: { requestId: '9', managerNote: 'OK', bypass: false }, responses: [{ data: { id: 9, status: 'APPROVED' } }] });
            await ApproveTimeOffRequest.receive(context);
            assert.strictEqual(context.requests[0].url, ORIGIN + '/api/v1/time-off/requests/9/approvals');
            assert.deepStrictEqual(context.requests[0].data, { managerNote: 'OK' });
            assert.strictEqual(context.sent[0].data.status, 'APPROVED');
        });

        it('FindWhosOut filters the entry type', async function() {
            const context = createContext({ content: { entryType: 'holiday', ignoreCalendarFilter: true, outputType: 'array' }, responses: [{ data: [
                { id: 1, type: 'timeOff', employeeId: 7, name: 'Ava', start: '2026-12-02', end: '2026-12-02' },
                { id: 2, type: 'holiday', name: 'Christmas', start: '2026-12-25', end: '2026-12-25' }] }] });
            await FindWhosOut.receive(context);
            assert.strictEqual(context.requests[0].params.filter, 'off');
            assert.deepStrictEqual(context.sent[0].data.result.map(entry => entry.id), [2]);
        });

        it('ListTimeOffTypes maps to picker options', function() {
            assert.deepStrictEqual(ListTimeOffTypes.toSelectArray({ result: [{ id: '78', name: 'Vacation', units: 'days' }] }), [{ label: 'Vacation (days)', value: '78' }]);
        });
    });

    describe('employee picker', function() {

        it('ListEmployees reads one page and labels employees by name, job and ID', async function() {
            const context = createContext({ responses: [{ data: { data: [
                { employeeId: 4, firstName: 'Charlotte', lastName: 'Abbott', jobTitleName: 'HR Administrator', status: 'Active' },
                { employeeId: 9, firstName: 'Ann', preferredName: 'Annie', lastName: 'Lee', status: 'Inactive' }] } }] });
            await ListEmployees.receive(context);
            assert.deepStrictEqual(context.requests[0].params, { 'page[limit]': 2500, sort: 'lastName' });
            assert.deepStrictEqual(ListEmployees.toSelectArray(context.sent[0].data), [
                { label: 'Charlotte Abbott · HR Administrator (ID 4)', value: '4' },
                { label: 'Annie Lee · Inactive (ID 9)', value: '9' }
            ]);
        });

        it('ListEmployees as a picker source answers an empty list on an error', async function() {
            const context = createContext({ properties: { isSource: true }, responses: [httpError(403)] });
            await ListEmployees.receive(context);
            assert.deepStrictEqual(context.sent[0].data, { result: [], count: 0 });
        });

        it('every Employee ID input offers the picker', function() {
            const core = path.join(__dirname, '../../core');
            for (const name of fs.readdirSync(core)) {
                const component = JSON.parse(fs.readFileSync(path.join(core, name, 'component.json'), 'utf8'));
                const input = (((component.inPorts || [])[0] || {}).inspector || { inputs: {} }).inputs.employeeId;
                if (input) {
                    assert.strictEqual(input.source && input.source.url, '/component/appmixer/bamboohr/core/ListEmployees?outPort=out', name);
                }
            }
        });
    });

    describe('files and dataset', function() {

        it('FindEmployeeFiles flattens categories and filters by name', async function() {
            const context = createContext({ content: { employeeId: '7', name: 'offer', outputType: 'array' }, responses: [{ data: { categories: [
                { id: 13, name: 'Signed', files: [{ id: 412, name: 'Offer letter', size: '100' }, { id: 413, name: 'Badge' }] }] } }] });
            await FindEmployeeFiles.receive(context);
            assert.deepStrictEqual(context.sent[0].data.result, [{ id: '412', name: 'Offer letter', size: 100, categoryId: '13', categoryName: 'Signed' }]);
        });

        it('FindEmployeeFiles treats 404 as no files', async function() {
            const context = createContext({ content: { employeeId: '7', outputType: 'array' }, responses: [httpError(404)] });
            await FindEmployeeFiles.receive(context);
            assert.strictEqual(context.sent[0].port, 'notFound');
        });

        it('buildMultipart carries the fields and the file', function() {
            const { body, contentType } = lib.buildMultipart({ category: '13', share: 'no' }, { name: 'file', filename: 'a"b.txt', content: Buffer.from('hello') });
            const text = body.toString();
            const boundary = contentType.split('boundary=')[1];
            assert.ok(text.startsWith('--' + boundary));
            assert.ok(text.includes('name="category"\r\n\r\n13\r\n'));
            assert.ok(text.includes('filename="a_b.txt"'));
            assert.ok(text.endsWith('--' + boundary + '--\r\n'));
        });

        it('QueryEmployeeDataset unwraps the fields of each row', async function() {
            const context = createContext({ content: { fields: 'firstName, lastName' }, responses: [{ data: { data: [{ fields: { firstName: 'Ava' } }], meta: { totalItems: 5 } } }] });
            await QueryEmployeeDataset.receive(context);
            assert.deepStrictEqual(context.requests[0].data.fields, ['firstName', 'lastName']);
            assert.deepStrictEqual(context.sent[0].data, { rows: [{ firstName: 'Ava' }], count: 1, totalItems: 5 });
        });
    });

    describe('MakeApiCall', function() {

        it('refuses a URL on another host before any request', async function() {
            for (const url of ['https://evil.example/api', '//evil.example/x', 'https://acme.bamboohr.com.evil.example/x']) {
                const context = createContext({ content: { url, method: 'GET' } });
                await assert.rejects(MakeApiCall.receive(context), CancelError);
                assert.strictEqual(context.requests.length, 0);
            }
        });

        it('keeps the access token over a mapped Authorization header', async function() {
            const context = createContext({ content: { url: '/api/v1/meta/fields', method: 'GET', headers: '{"Authorization":"Bearer x","X-Test":"1"}' }, responses: [{ data: [] }] });
            await MakeApiCall.receive(context);
            assert.strictEqual(context.requests[0].headers.Authorization, 'Bearer token-1234567890');
            assert.strictEqual(context.requests[0].headers['X-Test'], '1');
            assert.strictEqual(context.sent[0].data.statusCode, 200);
        });

        it('passes an error answer of the API through', async function() {
            const context = createContext({ content: { url: '/api/v1/employees/7', method: 'DELETE' }, responses: [httpError(403, {}, { message: 'Forbidden' })] });
            await MakeApiCall.receive(context);
            assert.strictEqual(context.sent[0].data.statusCode, 403);
            assert.deepStrictEqual(context.sent[0].data.body, { message: 'Forbidden' });
        });
    });

    describe('webhook triggers', function() {

        const KEY = 'private-key';
        const payload = { type: 'employee.created', timestamp: '2026-12-02T18:42:00+0000', data: { companyId: 1, employeeId: 77 } };

        it('start registers one event and keeps the key', async function() {
            const context = createContext({ responses: [{ status: 201, data: { id: 5, privateKey: KEY } }] });
            await EmployeeCreated.start(context);
            assert.deepStrictEqual(context.requests[0].data.events, ['employee.created']);
            assert.deepStrictEqual(context.savedState, { webhookId: '5', privateKey: KEY });
        });

        it('start keeps the webhook name short (BambooHR answers 500 to a long one)', async function() {
            const context = createContext({ responses: [{ status: 201, data: { id: 5, privateKey: KEY } }] });
            context.componentId = '17cf24b3-0b2a-4688-bddd-bc51fb52d767';
            await EmployeeCreated.start(context);
            assert.strictEqual(context.requests[0].data.name, 'Appmixer employee.created 17cf24b3');
        });

        it('EmployeeUpdated needs monitored fields', async function() {
            const context = createContext({ properties: { monitorFields: [] } });
            await assert.rejects(EmployeeUpdated.start(context), CancelError);
            const ok = createContext({ properties: { monitorFields: 'firstName,jobTitle' }, responses: [{ data: { id: 6, privateKey: KEY } }] });
            await EmployeeUpdated.start(ok);
            assert.deepStrictEqual(ok.requests[0].data.monitorFields, ['firstName', 'jobTitle']);
        });

        it('rejects a call without a valid signature, before any request or emit', async function() {
            for (const headers of [{}, { 'x-bamboohr-signature': 'bad', 'x-bamboohr-timestamp': '1' }]) {
                const context = createContext({ state: { privateKey: KEY }, webhook: { headers, data: payload } });
                await EmployeeCreated.receive(context);
                assert.strictEqual(context.responded[0].status, 403);
                assert.strictEqual(context.requests.length, 0);
                assert.strictEqual(context.sent.length, 0);
            }
        });

        it('emits a signed event once, with the employee read back', async function() {
            const raw = JSON.stringify(payload);
            const headers = { 'X-BambooHR-Signature': sign(KEY, raw, '1700000000'), 'X-BambooHR-Timestamp': '1700000000' };
            const context = createContext({ state: { privateKey: KEY }, webhook: { headers, data: payload }, responses: [{ data: { id: '77', firstName: 'Ava' } }] });
            await EmployeeCreated.receive(context);
            await EmployeeCreated.receive(context);
            assert.strictEqual(context.sent.length, 1);
            assert.deepStrictEqual(context.sent[0].data, { id: '77', firstName: 'Ava', eventType: 'employee.created', eventTimestamp: payload.timestamp, companyId: '1', employeeId: '77' });
            // Both deliveries are acknowledged, the repeat one too.
            assert.deepStrictEqual(context.responded.map(r => r.status), [200, 200]);
        });

        it('emits the event without the record when the employee cannot be read', async function() {
            const raw = JSON.stringify(payload);
            const headers = { 'X-BambooHR-Signature': sign(KEY, raw, '1700000000'), 'X-BambooHR-Timestamp': '1700000000' };
            for (const status of [403, 404]) {
                const context = createContext({
                    state: { privateKey: KEY }, webhook: { headers, data: payload }, responses: [httpError(status)]
                });
                await EmployeeCreated.receive(context);
                assert.deepStrictEqual(context.sent[0].data, { id: '77', eventType: 'employee.created', eventTimestamp: payload.timestamp, companyId: '1', employeeId: '77' });
                assert.deepStrictEqual(context.responded, [{ body: {}, status: 200 }]);
            }
        });

        it('acknowledges a verified call even when emitting fails', async function() {
            const raw = JSON.stringify(payload);
            const headers = { 'X-BambooHR-Signature': sign(KEY, raw, '1700000000'), 'X-BambooHR-Timestamp': '1700000000' };
            const context = createContext({
                state: { privateKey: KEY }, webhook: { headers, data: payload }, responses: [httpError(500)]
            });
            await assert.rejects(EmployeeCreated.receive(context), /500/);
            assert.deepStrictEqual(context.responded, [{ body: {}, status: 200 }]);
        });

        it('verifies against the raw body when the engine has it', function() {
            const raw = '{"type":"employee.deleted","timestamp":"t","data":{"employeeId":1}}';
            const content = { rawBody: raw, data: JSON.parse(raw), headers: { 'x-bamboohr-signature': sign(KEY, raw, '5'), 'x-bamboohr-timestamp': '5' } };
            assert.strictEqual(lib.verifySignature(KEY, content), true);
            assert.strictEqual(lib.verifySignature('other', content), false);
        });

        it('stop deletes the webhook', async function() {
            const context = createContext({ state: { webhookId: '5', privateKey: KEY } });
            await EmployeeCreated.stop(context);
            assert.strictEqual(context.requests[0].method, 'DELETE');
            assert.strictEqual(context.requests[0].url, ORIGIN + '/api/v1/webhooks/5');
        });
    });

    describe('polling triggers', function() {

        it('EmployeeChanged starts from now, then emits each change once', async function() {
            const context = createContext({ properties: { changeType: 'all' } });
            await EmployeeChanged.tick(context);
            assert.strictEqual(context.requests.length, 0);
            assert.ok(context.savedState.since);

            const feed = { latest: '2026-12-02T18:00:00+00:00', employees: {
                7: { id: '7', action: 'Updated', lastChanged: '2026-12-02T18:00:00+00:00' },
                8: { id: '8', action: 'Inserted', lastChanged: '2026-12-02T17:00:00+00:00' } } };
            context.httpRequest = async function(options) {
                this.requests.push(options);
                return { data: feed };
            };
            await EmployeeChanged.tick(context);
            assert.deepStrictEqual(context.sent.map(item => item.data.employeeId), ['8', '7']);
            // The same feed again (since is inclusive): the change at "latest" does not fire twice.
            feed.employees = { 7: feed.employees[7] };
            await EmployeeChanged.tick(context);
            assert.strictEqual(context.sent.length, 2);
        });

        it('NewTimeOffRequest skips the baseline and fires new requests once', async function() {
            const today = new Date().toISOString().slice(0, 10);
            const context = createContext({ responses: [{ data: [{ id: '1', created: today, status: { status: 'requested' } }] }] });
            await NewTimeOffRequest.tick(context);
            context.httpRequest = async function(options) {
                this.requests.push(options);
                return { data: [
                    { id: '1', created: today, status: { status: 'approved' } },
                    { id: '2', created: today, status: { status: 'requested' } },
                    { id: '3', created: '2020-01-01', status: { status: 'approved' } }] };
            };
            await NewTimeOffRequest.tick(context);
            await NewTimeOffRequest.tick(context);
            assert.deepStrictEqual(context.sent.map(item => item.data.id), ['2']);
        });

        it('TimeOffRequestStatusChanged fires on a status change with the previous status', async function() {
            const context = createContext({ properties: { statuses: ['approved'] }, responses: [{ data: [{ id: '1', status: { status: 'requested' } }] }] });
            await TimeOffRequestStatusChanged.tick(context);
            let list = [{ id: '1', status: { status: 'approved', lastChanged: '2026-12-02' } }];
            context.httpRequest = async function(options) {
                this.requests.push(options);
                return { data: list };
            };
            await TimeOffRequestStatusChanged.tick(context);
            await TimeOffRequestStatusChanged.tick(context);
            assert.strictEqual(context.sent.length, 1);
            assert.strictEqual(context.sent[0].data.previousStatus, 'requested');
            list = [{ id: '1', status: { status: 'canceled', lastChanged: '2026-12-03' } }];
            await TimeOffRequestStatusChanged.tick(context);
            assert.strictEqual(context.sent.length, 1, 'canceled is not among the chosen statuses');
        });
    });

    describe('lib.toCsv', function() {

        it('quotes per RFC 4180 and aligns columns', function() {
            assert.strictEqual(lib.toCsv([{ a: 'x,y', b: 1 }, { b: 2, c: 'q"z' }]), 'a,b,c\n"x,y",1,\n,2,"q""z"');
            assert.strictEqual(lib.toCsv([]), '');
        });
    });
});
