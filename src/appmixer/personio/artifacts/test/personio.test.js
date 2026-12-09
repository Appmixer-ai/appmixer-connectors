'use strict';

const assert = require('assert');
const crypto = require('crypto');

const lib = require('../../lib');
const auth = require('../../auth');
const FindPersons = require('../../core/FindPersons/FindPersons');
const GetPerson = require('../../core/GetPerson/GetPerson');
const CreatePerson = require('../../core/CreatePerson/CreatePerson');
const UpdatePerson = require('../../core/UpdatePerson/UpdatePerson');
const FindEmployments = require('../../core/FindEmployments/FindEmployments');
const GetAbsenceBalance = require('../../core/GetAbsenceBalance/GetAbsenceBalance');
const CreateAbsencePeriod = require('../../core/CreateAbsencePeriod/CreateAbsencePeriod');
const UpdateAbsencePeriod = require('../../core/UpdateAbsencePeriod/UpdateAbsencePeriod');
const DeleteAbsencePeriod = require('../../core/DeleteAbsencePeriod/DeleteAbsencePeriod');
const FindAbsencePeriods = require('../../core/FindAbsencePeriods/FindAbsencePeriods');
const CreateAttendancePeriod = require('../../core/CreateAttendancePeriod/CreateAttendancePeriod');
const UpdateAttendancePeriod = require('../../core/UpdateAttendancePeriod/UpdateAttendancePeriod');
const UploadDocument = require('../../core/UploadDocument/UploadDocument');
const DownloadDocument = require('../../core/DownloadDocument/DownloadDocument');
const GetReport = require('../../core/GetReport/GetReport');
const CreateApplication = require('../../core/CreateApplication/CreateApplication');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const ListOrgUnits = require('../../core/ListOrgUnits/ListOrgUnits');
const ListAbsenceTypes = require('../../core/ListAbsenceTypes/ListAbsenceTypes');
const NewPerson = require('../../core/NewPerson/NewPerson');
const PersonDeleted = require('../../core/PersonDeleted/PersonDeleted');
const NewDocument = require('../../core/NewDocument/NewDocument');

class CancelError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CancelError';
    }
}

const TOKEN = { data: { access_token: 'papi-token-1', expires_in: 86400 } };

const httpError = (status, data) => {
    const err = new Error('Request failed with status code ' + status);
    err.response = { status, headers: {}, data };
    return err;
};

// Responses are consumed in order; an Error makes httpRequest reject with it. The first request of
// a test is the token request unless a token is already cached.
const createContext = ({ content = {}, properties = {}, state, responses = [], webhook, files = {} } = {}) => {

    const context = {
        auth: { clientId: 'papi-client-1234567890', clientSecret: 'papi-secret' },
        config: {},
        properties,
        componentId: 'component-1',
        flowDescriptor: { 'component-1': { label: 'Find' } },
        messages: webhook ? { webhook: { content: webhook } } : { in: { content } },
        CancelError,
        requests: [],
        sent: [],
        responded: [],
        logs: [],
        cache: {},
        savedState: state,
        savedFiles: [],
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
        async log(entry) {
            this.logs.push(entry);
        },
        async lock() {
            return { unlock: async () => {} };
        },
        staticCache: {
            get: async (key) => context.cache[key],
            set: async (key, value) => {
                context.cache[key] = value;
            }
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
        async getFileInfo(fileId) {
            return files[fileId].info;
        },
        async loadFile(fileId) {
            return files[fileId].content;
        },
        async saveFileStream(name, content) {
            this.savedFiles.push({ name, content });
            return { fileId: 'file-1' };
        }
    };
    return context;
};

const apiRequests = (context) => context.requests.filter(r => !r.url.endsWith('/v2/auth/token'));

describe('personio', () => {

    beforeEach(() => {
        lib.clearTokenCache();
    });

    describe('auth and requests', () => {

        it('exchanges the client credentials for a token and sends the partner headers', async () => {
            const context = createContext({ responses: [TOKEN, { data: { _data: [] } }] });
            await lib.request(context, { path: '/v2/persons', params: { limit: 1 } });

            const [tokenRequest, apiRequest] = context.requests;
            assert.strictEqual(tokenRequest.method, 'POST');
            assert.strictEqual(tokenRequest.url, 'https://api.personio.de/v2/auth/token');
            const form = new URLSearchParams(tokenRequest.data);
            assert.strictEqual(form.get('grant_type'), 'client_credentials');
            assert.strictEqual(form.get('client_id'), 'papi-client-1234567890');
            assert.strictEqual(form.get('client_secret'), 'papi-secret');
            assert.strictEqual(apiRequest.headers.Authorization, 'Bearer papi-token-1');
            assert.strictEqual(apiRequest.headers['X-Personio-Partner-ID'], 'APPMIXER');
            assert.strictEqual(apiRequest.headers['X-Personio-App-ID'], 'APPMIXER');
        });

        it('reuses a cached token', async () => {
            const context = createContext({ responses: [TOKEN, { data: {} }, { data: {} }] });
            await lib.request(context, { path: '/v2/persons' });
            await lib.request(context, { path: '/v2/persons' });
            assert.strictEqual(context.requests.filter(r => r.url.endsWith('/v2/auth/token')).length, 1);
        });

        it('renews the token once on 401', async () => {
            const context = createContext({
                responses: [TOKEN, httpError(401, { errors: [{ title: 'Unauthorized' }] }),
                    { data: { access_token: 'papi-token-2', expires_in: 86400 } }, { data: { ok: true } }]
            });
            const { data } = await lib.request(context, { path: '/v2/persons' });
            assert.deepStrictEqual(data, { ok: true });
            assert.strictEqual(context.requests[3].headers.Authorization, 'Bearer papi-token-2');
        });

        it('turns client errors into a CancelError with the Personio detail', async () => {
            const context = createContext({
                responses: [TOKEN, httpError(422, { errors: [{ title: 'Unprocessable', detail: 'first_name is required' }] })]
            });
            await assert.rejects(lib.request(context, { method: 'POST', path: '/v2/persons', data: {} }), (err) => {
                assert.ok(err instanceof CancelError);
                assert.match(err.message, /422/);
                assert.match(err.message, /first_name is required/);
                return true;
            });
        });

        it('keeps 429 and 5xx retryable', async () => {
            const context = createContext({ responses: [TOKEN, httpError(429, {})] });
            await assert.rejects(lib.request(context, { path: '/v2/persons' }), (err) => {
                assert.ok(!(err instanceof CancelError));
                return true;
            });
        });

        it('reports a rejected credential as a CancelError', async () => {
            const context = createContext({ responses: [httpError(401, { error: 'invalid_client', error_description: 'Bad credentials' })] });
            await assert.rejects(lib.request(context, { path: '/v2/persons' }), (err) => {
                assert.ok(err instanceof CancelError);
                assert.match(err.message, /Bad credentials/);
                return true;
            });
        });

        it('validates the account with a fresh token and one read', async () => {
            const context = createContext({ responses: [TOKEN, { data: { _data: [] } }] });
            const ctx = { ...context, clientId: 'papi-client-1234567890', clientSecret: 'papi-secret', auth: undefined };
            assert.strictEqual(await auth.definition.validate(ctx), true);
            const profile = await auth.definition.requestProfileInfo(ctx);
            assert.ok(!profile.name.includes('papi-client-1234567890'));
        });
    });

    describe('persons', () => {

        it('FindPersons sends the filters and returns one page', async () => {
            const context = createContext({
                content: { email: ' jen@example.com ', status: 'ACTIVE', personIds: '1, 2', outputType: 'array' },
                responses: [TOKEN, { data: { _data: [{ id: '1', email: 'jen@example.com', _meta: { links: {} } }] } }]
            });
            await FindPersons.receive(context);
            const [req] = apiRequests(context);
            assert.deepStrictEqual(req.params, { limit: 50, email: 'jen@example.com', status: 'ACTIVE', id: '1,2' });
            assert.deepStrictEqual(context.sent[0], { port: 'out', data: { result: [{ id: '1', email: 'jen@example.com' }], count: 1 } });
        });

        it('FindPersons sends notFound when nothing matches', async () => {
            const context = createContext({ content: { outputType: 'first' }, responses: [TOKEN, { data: { _data: [] } }] });
            await FindPersons.receive(context);
            assert.strictEqual(context.sent[0].port, 'notFound');
        });

        it('GetPerson requires the ID', async () => {
            const context = createContext({ content: {} });
            await assert.rejects(GetPerson.receive(context), /Person ID is required/);
        });

        it('CreatePerson sends the person with one employment', async () => {
            const context = createContext({
                content: {
                    firstName: 'Jen', lastName: 'Doe', email: 'jen@example.com', positionTitle: 'Engineer',
                    employmentStartDate: '2026-04-01', departmentId: '42', teamId: '7', costCenterId: '123',
                    weeklyWorkingHours: '40', customAttributes: '{"dynamic_1": "Red"}'
                },
                responses: [TOKEN, { status: 201, data: { id: 3003, employments: [{ id: 'e-1' }] } }]
            });
            await CreatePerson.receive(context);
            const [req] = apiRequests(context);
            assert.strictEqual(req.method, 'POST');
            assert.deepStrictEqual(req.data, {
                first_name: 'Jen',
                last_name: 'Doe',
                email: 'jen@example.com',
                custom_attributes: [{ id: 'dynamic_1', value: 'Red' }],
                employments: [{
                    position: { title: 'Engineer' },
                    employment_start_date: '2026-04-01',
                    org_units: [{ type: 'department', id: '42' }, { type: 'team', id: '7' }],
                    cost_centers: [{ id: '123', weight: 100 }],
                    weekly_working_hours: 40
                }]
            });
            assert.deepStrictEqual(context.sent[0].data, { id: '3003', employmentId: 'e-1' });
        });

        it('UpdatePerson sends only the set fields and refuses an empty update', async () => {
            const context = createContext({ content: { personId: '3003', lastName: 'Smith' }, responses: [TOKEN, { status: 204 }] });
            await UpdatePerson.receive(context);
            const [req] = apiRequests(context);
            assert.strictEqual(req.method, 'PATCH');
            assert.strictEqual(req.url, 'https://api.personio.de/v2/persons/3003');
            assert.deepStrictEqual(req.data, { last_name: 'Smith' });

            await assert.rejects(UpdatePerson.receive(createContext({ content: { personId: '3003' } })), /at least one field/);
        });

        it('encodes IDs in the path', async () => {
            const context = createContext({ content: { personId: '../x' }, responses: [TOKEN, { data: { _data: [] } }] });
            await FindEmployments.receive(context);
            assert.strictEqual(apiRequests(context)[0].url, 'https://api.personio.de/v2/persons/..%2Fx/employments');
        });

        it('GetAbsenceBalance maps the v1 balances', async () => {
            const context = createContext({
                content: { personId: '3003' },
                responses: [TOKEN, { data: { success: true, data: [{ id: 1, name: 'Vacation', category: 'custom_absence', balance: 10, available_balance: 8 }] } }]
            });
            await GetAbsenceBalance.receive(context);
            assert.strictEqual(apiRequests(context)[0].url, 'https://api.personio.de/v1/company/employees/3003/absences/balance');
            assert.deepStrictEqual(context.sent[0].data, {
                personId: '3003',
                balances: [{ id: '1', name: 'Vacation', category: 'custom_absence', balance: 10, available_balance: 8 }],
                count: 1
            });
        });
    });

    describe('absences and attendances', () => {

        it('CreateAbsencePeriod sends full days by default and returns the stored period', async () => {
            const context = createContext({
                content: { personId: '3003', absenceTypeId: 'type-1', startDate: '2026-07-06', endDate: '2026-07-10', skipApproval: true },
                responses: [TOKEN, { status: 201, data: { id: 'ap-1' } }, { data: { id: 'ap-1', _meta: {} } }]
            });
            await CreateAbsencePeriod.receive(context);
            const [create, get] = apiRequests(context);
            assert.deepStrictEqual(create.params, { skip_approval: true });
            assert.deepStrictEqual(create.data, {
                person: { id: '3003' },
                absence_type: { id: 'type-1' },
                starts_from: { date_time: '2026-07-06T00:00:00', type: 'FIRST_HALF' },
                // Personio ends a day-based period at midnight after its last day.
                ends_at: { date_time: '2026-07-11T00:00:00', type: 'SECOND_HALF' }
            });
            assert.strictEqual(get.url, 'https://api.personio.de/v2/absence-periods/ap-1');
            assert.deepStrictEqual(context.sent[0].data, { id: 'ap-1' });
        });

        it('CreateAbsencePeriod sends a single day as midnight to next midnight', async () => {
            const context = createContext({
                content: { personId: '3003', absenceTypeId: 'type-1', startDate: '2026-12-31' },
                responses: [TOKEN, { status: 201, data: { id: 'ap-3' } }, { data: { id: 'ap-3' } }]
            });
            await CreateAbsencePeriod.receive(context);
            const [create] = apiRequests(context);
            assert.deepStrictEqual(create.data.starts_from, { date_time: '2026-12-31T00:00:00', type: 'FIRST_HALF' });
            assert.deepStrictEqual(create.data.ends_at, { date_time: '2027-01-01T00:00:00', type: 'SECOND_HALF' });
        });

        it('CreateAbsencePeriod keeps a half day at the end on the last day', async () => {
            const context = createContext({
                content: { personId: '3003', absenceTypeId: 'type-1', startDate: '2026-07-06', endHalf: 'FIRST_HALF' },
                responses: [TOKEN, { status: 201, data: { id: 'ap-4' } }, { data: { id: 'ap-4' } }]
            });
            await CreateAbsencePeriod.receive(context);
            const [create] = apiRequests(context);
            assert.deepStrictEqual(create.data.ends_at, { date_time: '2026-07-07T00:00:00', type: 'FIRST_HALF' });
        });

        it('UpdateAbsencePeriod moves the end and keeps the stored start (Personio patches dates as a pair)', async () => {
            const stored = {
                id: 'ap-1',
                starts_from: { date_time: '2026-07-06T00:00:00', type: 'SECOND_HALF' },
                ends_at: { date_time: '2026-07-08T00:00:00', type: 'SECOND_HALF' }
            };
            const context = createContext({
                content: { absencePeriodId: 'ap-1', endDate: '2026-07-12' },
                responses: [TOKEN, { data: stored }, { status: 204 }]
            });
            await UpdateAbsencePeriod.receive(context);
            const [get, req] = apiRequests(context);
            assert.strictEqual(get.url, 'https://api.personio.de/v2/absence-periods/ap-1');
            assert.strictEqual(req.method, 'PATCH');
            assert.match(req.headers.Accept, /application\/problem\+json/);
            assert.deepStrictEqual(req.data, {
                starts_from: { date_time: '2026-07-06T00:00:00', type: 'SECOND_HALF' },
                ends_at: { date_time: '2026-07-13T00:00:00', type: 'SECOND_HALF' }
            });
        });

        it('UpdateAbsencePeriod sends a comment alone without reading the period', async () => {
            const context = createContext({
                content: { absencePeriodId: 'ap-1', comment: 'Moved' },
                responses: [TOKEN, { status: 204 }]
            });
            await UpdateAbsencePeriod.receive(context);
            const reqs = apiRequests(context);
            assert.strictEqual(reqs.length, 1);
            assert.deepStrictEqual(reqs[0].data, { comment: 'Moved' });
        });

        it('DeleteAbsencePeriod accepts the problem+json answer Personio requires', async () => {
            const context = createContext({ content: { absencePeriodId: 'ap-1' }, responses: [TOKEN, { status: 204, data: '' }] });
            await DeleteAbsencePeriod.receive(context);
            const [req] = apiRequests(context);
            assert.strictEqual(req.method, 'DELETE');
            assert.strictEqual(req.url, 'https://api.personio.de/v2/absence-periods/ap-1');
            assert.match(req.headers.Accept, /application\/problem\+json/);
            assert.deepStrictEqual(context.sent[0], { data: {}, port: 'out' });
        });

        it('CreateAbsencePeriod sends times for hour-based absences', async () => {
            const context = createContext({
                content: { personId: '3003', absenceTypeId: 'type-2', startDate: '2026-07-06', startTime: '9:00', endTime: '13:30' },
                responses: [TOKEN, { data: { id: 'ap-2' } }, { data: { id: 'ap-2' } }]
            });
            await CreateAbsencePeriod.receive(context);
            const [create] = apiRequests(context);
            assert.deepStrictEqual(create.data.starts_from, { date_time: '2026-07-06T09:00:00' });
            assert.deepStrictEqual(create.data.ends_at, { date_time: '2026-07-06T13:30:00' });
            assert.strictEqual(create.params, undefined);
        });

        it('UpdateAbsencePeriod needs a date for a new time', async () => {
            const context = createContext({ content: { absencePeriodId: 'ap-1', endTime: '12:00' } });
            await assert.rejects(UpdateAbsencePeriod.receive(context), /End Date is required/);
        });

        it('FindAbsencePeriods turns dates into RFC 3339 date-time filters', async () => {
            const context = createContext({
                content: { personId: '3003', startsFrom: '2026-07-01', startsUntil: '2026-07-31', outputType: 'array' },
                responses: [TOKEN, { data: { _data: [{ id: 'ap-1' }] } }]
            });
            await FindAbsencePeriods.receive(context);
            assert.deepStrictEqual(apiRequests(context)[0].params, {
                limit: 100,
                'person.id': '3003',
                'starts_from.date_time.gte': '2026-07-01T00:00:00Z',
                'starts_from.date_time.lte': '2026-07-31T23:59:59Z'
            });
        });

        it('CreateAttendancePeriod ends a night shift on the next day', async () => {
            const context = createContext({
                content: { personId: '3003', date: '2026-03-02', startTime: '22:00', endTime: '06:00', projectId: '12' },
                responses: [TOKEN, { data: { id: 'at-1' } }, { data: { id: 'at-1' } }]
            });
            await CreateAttendancePeriod.receive(context);
            assert.deepStrictEqual(apiRequests(context)[0].data, {
                person: { id: '3003' },
                type: 'WORK',
                start: { date_time: '2026-03-02T22:00:00' },
                end: { date_time: '2026-03-03T06:00:00' },
                project: { id: '12' }
            });
        });

        it('UpdateAttendancePeriod rejects a time without a date and a bad time', async () => {
            await assert.rejects(UpdateAttendancePeriod.receive(createContext({ content: { attendancePeriodId: 'a', startTime: '09:00' } })), /Date is required/);
            await assert.rejects(UpdateAttendancePeriod.receive(createContext({ content: { attendancePeriodId: 'a', date: '2026-03-02', startTime: '25:00' } })), /time of day/);
        });
    });

    describe('documents, reports, recruiting', () => {

        it('UploadDocument posts a multipart body to v1', async () => {
            const context = createContext({
                content: { personId: '3003', fileId: 'f1', categoryId: '5', comment: 'Signed' },
                files: { f1: { info: { filename: 'contract.pdf', contentType: 'application/pdf', length: 4 }, content: Buffer.from('%PDF') } },
                responses: [TOKEN, { status: 201, data: { success: true, data: { id: 77, attributes: { title: 'contract.pdf', category: { id: 5 } } } } }]
            });
            await UploadDocument.receive(context);
            const [req] = apiRequests(context);
            assert.strictEqual(req.url, 'https://api.personio.de/v1/company/documents');
            assert.match(req.headers['Content-Type'], /^multipart\/form-data; boundary=/);
            const body = req.data.toString('utf8');
            assert.ok(body.includes('name="employee_id"\r\n\r\n3003'));
            assert.ok(body.includes('name="category_id"\r\n\r\n5'));
            assert.ok(body.includes('filename="contract.pdf"'));
            assert.deepStrictEqual(context.sent[0].data, { id: '77', title: 'contract.pdf', categoryId: '5', personId: '3003' });
        });

        it('DownloadDocument stores the file under its name', async () => {
            const context = createContext({
                content: { documentId: 'd-1' },
                responses: [TOKEN, { data: Buffer.from('abc'), headers: { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="a b.pdf"' } }]
            });
            await DownloadDocument.receive(context);
            assert.strictEqual(apiRequests(context)[0].responseType, 'arraybuffer');
            assert.deepStrictEqual(context.sent[0].data, { fileId: 'file-1', fileName: 'a b.pdf', contentType: 'application/pdf', size: 3 });
        });

        it('GetReport flattens typed cells into rows', async () => {
            const context = createContext({
                content: { reportId: 'r-1' },
                responses: [TOKEN, { data: {
                    report_config: { title: 'Headcount' },
                    _data: [[
                        { attribute_id: 'name', string_value: { value: 'Jen' } },
                        { attribute_id: 'count', numeric_value: { number: 3 } },
                        { attribute_id: 'tags', options_value: { options: [{ key: 'a', value: 'A' }] } }
                    ]],
                    _meta: { columns: [{ name: 'name', display: 'Name', type: 'string' }] }
                } }]
            });
            await GetReport.receive(context);
            assert.deepStrictEqual(context.sent[0].data, {
                id: 'r-1',
                name: 'Headcount',
                columns: [{ id: 'name', name: 'Name', type: 'string' }],
                rows: [{ name: 'Jen', count: 3, tags: ['A'] }],
                count: 1
            });
        });

        it('CreateApplication sends a numeric job ID and the dry run flag', async () => {
            const context = createContext({
                content: { jobId: '9823749', firstName: 'Alex', lastName: 'Miller', email: 'alex@example.com', tags: 'a, b', dryRun: true },
                responses: [TOKEN, { status: 201, data: '' }]
            });
            await CreateApplication.receive(context);
            const [req] = apiRequests(context);
            assert.deepStrictEqual(req.params, { dryRun: true });
            assert.strictEqual(req.data.job_position_id, 9823749);
            assert.deepStrictEqual(req.data.tags, ['a', 'b']);
            assert.deepStrictEqual(context.sent[0].data, { jobId: '9823749', email: 'alex@example.com', firstName: 'Alex', lastName: 'Miller', dryRun: true });
        });
    });

    describe('MakeApiCall', () => {

        it('calls a relative path with parameters and keeps the account token', async () => {
            const context = createContext({
                content: { url: '/v2/persons', method: 'GET', parameters: '{"limit":"1"}', headers: '{"Authorization":"Bearer evil","X-Test":"1"}' },
                responses: [TOKEN, { status: 200, headers: { a: 'b' }, data: { _data: [] } }]
            });
            await MakeApiCall.receive(context);
            const [req] = apiRequests(context);
            assert.strictEqual(req.url, 'https://api.personio.de/v2/persons');
            assert.deepStrictEqual(req.params, { limit: '1' });
            assert.strictEqual(req.headers.Authorization, 'Bearer papi-token-1');
            assert.strictEqual(req.headers['X-Test'], '1');
            assert.deepStrictEqual(context.sent[0].data, { statusCode: 200, headers: { a: 'b' }, body: { _data: [] } });
        });

        it('refuses other hosts', async () => {
            for (const url of ['https://evil.com/v2/persons', '//evil.com/x', 'https://api.personio.de.evil.com/x']) {
                const context = createContext({ content: { url, method: 'GET' } });
                await assert.rejects(MakeApiCall.receive(context), CancelError);
                assert.strictEqual(context.requests.length, 0);
            }
        });
    });

    describe('sources', () => {

        it('ListOrgUnits asks for teams when the inspector passes orgUnitType', async () => {
            const context = createContext({
                properties: { isSource: true, orgUnitType: 'team' },
                responses: [TOKEN, { data: { _data: [{ id: 7, type: 'team', name: 'Blue' }] } }]
            });
            await ListOrgUnits.receive(context);
            assert.deepStrictEqual(apiRequests(context)[0].params, { type: 'team', limit: 100, sort: 'name' });
            assert.deepStrictEqual(ListOrgUnits.toSelectArray(context.sent[0].data), [{ label: 'Blue', value: '7' }]);
        });

        it('a failing source yields an empty list in the inspector', async () => {
            const context = createContext({ properties: { isSource: true }, responses: [TOKEN, httpError(403, { errors: [{ title: 'Forbidden' }] })] });
            await ListAbsenceTypes.receive(context);
            assert.deepStrictEqual(context.sent[0].data, { result: [], count: 0 });
        });
    });

    describe('webhooks', () => {

        const SECRET = 's'.repeat(64);

        it('verifies Personio signatures with the documented test vector', () => {
            const secret = '5e54aea2f2746789e0a569d6208f2cf40944b3ba262f344628816bd8ea20dc28';
            const signature = 'a8bf1302902ef5eb7e215be6609aa86462adeb7cbc378811801fea691e0f064d';
            const now = Date.parse('2026-06-24T15:01:00Z');
            assert.strictEqual(lib.verifySignature(secret, '2026-06-24T15:00:00Z', 'x,' + signature, '{"event":"ping"}', now), true);
            assert.strictEqual(lib.verifySignature(secret, '2026-06-24T15:00:00Z', signature, '{"event":"pong"}', now), false);
            // Outside the 5 minute tolerance.
            assert.strictEqual(lib.verifySignature(secret, '2026-06-24T14:50:00Z', signature, '{"event":"ping"}', now), false);
        });

        it('start registers an enabled webhook with a secret header', async () => {
            const context = createContext({
                responses: [TOKEN, { status: 201, data: { id: 'wh-1', signing: { active_secret: { id: 'k1', value: 'sign-1' } } } }]
            });
            await NewPerson.start(context);
            const [req] = apiRequests(context);
            assert.strictEqual(req.url, 'https://api.personio.de/v2/webhooks');
            assert.strictEqual(req.data.status, 'ENABLED');
            assert.strictEqual(req.data.auth_type, 'CUSTOM');
            assert.deepStrictEqual(req.data.enabled_events, ['person.created']);
            const secret = req.data.custom_headers['X-Appmixer-Webhook-Secret'];
            assert.match(secret, /^[0-9a-f]{64}$/);
            assert.deepStrictEqual(context.savedState, { webhookId: 'wh-1', secret, signingSecret: 'sign-1' });
        });

        it('stop deletes the webhook and tolerates 404', async () => {
            const context = createContext({ state: { webhookId: 'wh-1' }, responses: [TOKEN, httpError(404, {})] });
            await NewPerson.stop(context);
            assert.strictEqual(apiRequests(context)[0].method, 'DELETE');
            assert.deepStrictEqual(context.savedState, {});
        });

        it('rejects a call without the secret before any request', async () => {
            const context = createContext({
                state: { webhookId: 'wh-1', secret: SECRET },
                webhook: { headers: {}, data: { event_name: 'person.created', payload: { person: { id: '1' } } } }
            });
            await NewPerson.receive(context);
            assert.deepStrictEqual(context.responded, [{ body: { error: 'Forbidden' }, status: 403 }]);
            assert.strictEqual(context.requests.length, 0);
            assert.strictEqual(context.sent.length, 0);
        });

        it('rejects a raw body with a wrong signature', async () => {
            const rawBody = '{"event_name":"person.deleted","payload":{"person":{"id":"1"}}}';
            const timestamp = new Date().toISOString();
            const context = createContext({
                state: { secret: SECRET, signingSecret: 'sign-1' },
                webhook: {
                    headers: { 'x-appmixer-webhook-secret': SECRET, 'x-personio-webhook-timestamp': timestamp, 'x-personio-webhook-signature': 'bad' },
                    data: JSON.parse(rawBody),
                    rawBody
                }
            });
            await PersonDeleted.receive(context);
            assert.strictEqual(context.responded[0].status, 403);

            const good = crypto.createHmac('sha256', 'sign-1').update(timestamp + '.' + rawBody).digest('hex');
            const ok = createContext({
                state: { secret: SECRET, signingSecret: 'sign-1' },
                webhook: {
                    headers: { 'x-appmixer-webhook-secret': SECRET, 'x-personio-webhook-timestamp': timestamp, 'x-personio-webhook-signature': good },
                    data: JSON.parse(rawBody),
                    rawBody
                }
            });
            await PersonDeleted.receive(ok);
            assert.deepStrictEqual(ok.sent[0], { port: 'out', data: { id: '1', eventName: 'person.deleted' } });
        });

        it('emits the person once per event and ignores other events', async () => {
            const webhook = {
                headers: { 'X-Appmixer-Webhook-Secret': SECRET },
                data: { event_name: 'person.created', occurred_at: '2026-03-02T09:15:02Z', company_id: 121315, payload: { person: { id: '3003' } } }
            };
            const context = createContext({
                state: { secret: SECRET },
                webhook,
                responses: [TOKEN, { data: { id: '3003', first_name: 'Jen', _meta: {} } }]
            });
            await NewPerson.receive(context);
            assert.deepStrictEqual(context.sent, [{
                port: 'out',
                data: { id: '3003', first_name: 'Jen', eventName: 'person.created', occurredAt: '2026-03-02T09:15:02Z', companyId: '121315' }
            }]);
            // The same delivery again: deduplicated.
            await NewPerson.receive(context);
            assert.strictEqual(context.sent.length, 1);

            const ping = createContext({ state: { secret: SECRET }, webhook: { headers: { 'X-Appmixer-Webhook-Secret': SECRET }, data: { event: 'ping' } } });
            await NewPerson.receive(ping);
            assert.strictEqual(ping.sent.length, 0);
            assert.deepStrictEqual(ping.responded, [{ body: {}, status: 200 }]);
        });

        it('NewDocument looks the document up among the owner\'s documents', async () => {
            const context = createContext({
                state: { secret: SECRET },
                webhook: {
                    headers: { 'X-Appmixer-Webhook-Secret': SECRET },
                    data: { event_name: 'document.created', occurred_at: 't', payload: { document: { id: 'd-1', owner: { id: '3003' } } } }
                },
                responses: [TOKEN, { data: { _data: [{ id: 'd-0' }, { id: 'd-1', name: 'a.pdf' }] } }]
            });
            await NewDocument.receive(context);
            assert.deepStrictEqual(apiRequests(context)[0].params, { owner_id: '3003', limit: 200 });
            assert.deepStrictEqual(context.sent[0].data, { id: 'd-1', name: 'a.pdf', eventName: 'document.created', occurredAt: 't' });
        });

        it('test() emits a real person and throws for deleted events', async () => {
            const context = createContext({ responses: [TOKEN, { data: { _data: [{ id: '3003', created_at: '2026-03-02T09:15:00Z' }] } }] });
            await NewPerson.test(context);
            assert.deepStrictEqual(context.sent[0].data, { id: '3003', created_at: '2026-03-02T09:15:00Z', eventName: 'person.created', occurredAt: '2026-03-02T09:15:00Z' });
            await assert.rejects(PersonDeleted.test(createContext()), CancelError);
        });
    });

    describe('helpers', () => {

        it('toCustomAttributes accepts both shapes', () => {
            const context = createContext();
            assert.deepStrictEqual(lib.toCustomAttributes(context, '[{"id":"dynamic_1","value":["a",2]}]'), [{ id: 'dynamic_1', value: ['a', '2'] }]);
            assert.deepStrictEqual(lib.toCustomAttributes(context, { dynamic_2: 5 }), [{ id: 'dynamic_2', value: '5' }]);
            assert.throws(() => lib.toCustomAttributes(context, '{bad'), CancelError);
        });

        it('toCsv quotes cells per RFC 4180', () => {
            assert.strictEqual(lib.toCsv([{ a: 'x,y', b: { c: 1 } }]), 'a,b\n"x,y","{""c"":1}"');
        });
    });
});
