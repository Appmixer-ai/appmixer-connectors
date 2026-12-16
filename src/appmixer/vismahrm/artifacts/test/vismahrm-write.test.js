'use strict';

const assert = require('assert');
const crypto = require('crypto');

const lib = require('../../lib');
const routes = require('../../routes');
const CreateEmployee = require('../../core/CreateEmployee/CreateEmployee');
const UpdateEmployee = require('../../core/UpdateEmployee/UpdateEmployee');
const DeleteDraftEmployee = require('../../core/DeleteDraftEmployee/DeleteDraftEmployee');
const FindPositions = require('../../core/FindPositions/FindPositions');
const CreatePosition = require('../../core/CreatePosition/CreatePosition');
const UpdatePosition = require('../../core/UpdatePosition/UpdatePosition');
const GetCompanySettings = require('../../core/GetCompanySettings/GetCompanySettings');
const EmployeeChanged = require('../../core/EmployeeChanged/EmployeeChanged');
const EmployeeChangedPolling = require('../../core/EmployeeChangedPolling/EmployeeChangedPolling');

class CancelError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CancelError';
    }
}

const TODAY = lib.today();
const KEY_A = 'key-a-0123456789abcdef';
const CONFIG = { clientId: 'isv_test_client', clientSecret: 'secret-1', tenantKeys: JSON.stringify({ 'TENANT-A': KEY_A }) };
const JOB_URL = 'https://api.employeecore.hrm.visma.net/v2/employees/jobs/job-1';

const token = (value = 'token') => ({ data: { access_token: value, expires_in: 3600 } });
const accepted = (location = '/v2/employees/jobs/job-1') => ({ status: 202, headers: { location }, data: '' });
const job = (status, extra = {}) => ({ data: { id: 'job-1', status, ...extra } });
const httpError = (status, data) => {
    const err = new Error('Request failed with status code ' + status);
    err.response = { status, headers: {}, data };
    return err;
};

const employee = (overrides = {}) => ({
    id: 'emp-9',
    number: 'E2E-1',
    tenantId: 'tenant-a',
    isDraft: true,
    gender: 'Female',
    lastChange: '2026-12-16T08:00:00Z',
    personNames: [{ firstName: 'Kari', lastName: 'Old', activeEnd: '2020-01-01' }, { firstName: 'Kari', lastName: 'Draft' }],
    personIds: [{ typeOfId: 'DNumber', id: '64097297175' }],
    emails: [{ type: 'Private', address: 'kari@private.no' }],
    salaryPaymentMethod: { paymentType: 'bank', localBankAccount: '86011117947' },
    _embedded: { positions: [{ id: 'pos-1', activeStart: '2021-01-01', salaryInformation: [{ monthlySalary: '1000' }] }] },
    ...overrides
});

const createContext = ({ content = {}, messages, properties = {}, responses = [], state = {} } = {}) => {

    const cache = new Map();
    const context = {
        auth: { tenantId: 'tenant-a', connectionKey: KEY_A },
        config: CONFIG,
        properties,
        componentId: 'component-1',
        messages: messages || { in: { content } },
        state,
        CancelError,
        requests: [],
        sent: [],
        logs: [],
        timeouts: [],
        listeners: [],
        async httpRequest(options) {
            context.requests.push(options);
            const next = responses.shift();
            if (!next) {
                throw new Error('Unexpected request ' + options.method + ' ' + options.url);
            }
            if (next instanceof Error) {
                throw next;
            }
            return { status: 200, headers: {}, ...next };
        },
        async sendJson(payload, port) { context.sent.push({ payload, port }); },
        async log(entry) { context.logs.push(entry); },
        async lock() { return { unlock() {} }; },
        async setTimeout(payload, ms) { context.timeouts.push({ payload, ms }); },
        async saveState(value) { context.state = value; },
        async loadState() { return context.state; },
        async addListener(name, params) { context.listeners.push({ name, params }); },
        async removeListener(name) { context.listeners = context.listeners.filter(item => item.name !== name); },
        async response() { context.responded = true; },
        staticCache: {
            async get(key) { return cache.get(key); },
            async set(key, value) { cache.set(key, value); }
        }
    };
    return context;
};

const apiRequests = (context) => context.requests.filter(item => item.url !== lib.TOKEN_URL);

describe('vismahrm writes, jobs and triggers', () => {

    const originalSleep = lib.sleep;

    beforeEach(() => {
        lib.clearTokenCache();
        lib.sleep = async () => {};
    });

    after(() => {
        lib.sleep = originalSleep;
    });

    describe('Create Employee', () => {

        it('asks for the write scope, sends the media type, waits for the job and outputs the employee without personal data', async () => {

            const context = createContext({
                content: { number: 'E2E-1', firstName: 'Kari', lastName: 'Draft', isDraft: true, personId: '64097297175', personIdType: 'DNumber' },
                responses: [
                    token('write-token'),
                    accepted(),
                    token('read-token'),
                    job('InProgress'),
                    job('Succeeded', { artifactId: 'emp-9', validationResults: [{ severity: 'Warning', message: 'Check the address' }] }),
                    { data: employee() }
                ]
            });
            await CreateEmployee.receive(context);

            const writeToken = new URLSearchParams(context.requests[0].data);
            assert.strictEqual(writeToken.get('scope'), lib.READ_SCOPE + ' ' + lib.WRITE_SCOPE);
            const readToken = new URLSearchParams(context.requests[2].data);
            assert.strictEqual(readToken.get('scope'), lib.READ_SCOPE);

            const post = context.requests[1];
            assert.strictEqual(post.method, 'POST');
            assert.strictEqual(post.url, lib.API_BASE_URL + '/employees/withPosition');
            assert.strictEqual(post.headers['Content-Type'], lib.EMPLOYEE_MEDIA_TYPE);
            assert.strictEqual(post.headers.Authorization, 'Bearer write-token');
            assert.deepStrictEqual(post.data.personIds, [{ typeOfId: 'DNumber', id: '64097297175' }]);
            assert.strictEqual(post.data.isDraft, true);
            assert.strictEqual(post.data.positions, undefined);
            assert.strictEqual(context.requests[3].url, JOB_URL);

            assert.strictEqual(context.sent.length, 1);
            const { payload, port } = context.sent[0];
            assert.strictEqual(port, 'out');
            assert.strictEqual(payload.id, 'emp-9');
            assert.strictEqual(payload.lastName, 'Draft');
            assert.deepStrictEqual(payload.warnings, ['Check the address']);
            const text = JSON.stringify(payload);
            assert(!text.includes('64097297175') && !text.includes('86011117947') && !text.includes('monthlySalary'));
        });

        it('builds the first position and the salary as Visma documents them', () => {

            const body = CreateEmployee.buildEmployee({ CancelError }, {
                firstName: 'Robert', lastName: 'Trully', personId: '67024795818', dateOfBirth: '1983-03-14', countryCode: 'no',
                paymentType: 'cash', positionStart: '2026-12-01', typeOfPosition: 'Ordinary', employmentForm: 'fast',
                typeOfWork: '1233101', workTimeAgreementId: '0387f476-2471-4816-8b94-cdabb8fe4c21', partTimeFactor: 100,
                salaryAmount: 45000, taxUnitId: 'tu-1', tagIds: 'tag-1, tag-2'
            });
            assert.deepStrictEqual(body.address, { countryCode: 'NO' });
            assert.deepStrictEqual(body.personIds, [{ typeOfId: 'NationalID', id: '67024795818' }]);
            assert.deepStrictEqual(body.salaryPaymentMethod, { paymentType: 'cash' });
            assert.deepStrictEqual(body.positions, [{
                activeStart: '2026-12-01',
                typeOfPosition: 'Ordinary',
                employmentForm: [{ value: 'fast' }],
                typeOfWork: [{ value: '1233101' }],
                workTimeAgreement: [{ value: '0387f476-2471-4816-8b94-cdabb8fe4c21' }],
                partTimeFactors: [{ value: 100 }],
                salaryInformation: [{ salaryType: 'Period', contractSalaryType: 'Monthly', monthlySalary: '45000' }],
                taxUnitIds: [{ value: 'tu-1' }],
                tags: ['tag-1', 'tag-2']
            }]);
        });

        it('requires a position unless the employee is a draft, and a bank account for bank payment', () => {

            assert.throws(() => CreateEmployee.buildEmployee({ CancelError }, { firstName: 'A', lastName: 'B' }), /Position Start is required/);
            assert.throws(() => CreateEmployee.buildEmployee({ CancelError }, { firstName: 'A', lastName: 'B', isDraft: true, paymentType: 'bank' }),
                /Bank Account is required/);
            assert.throws(() => CreateEmployee.buildEmployee({ CancelError }, { lastName: 'B', isDraft: true }), /First Name is required/);
        });

        it('fails with the validation errors of a failed job, without the rejected values', async () => {

            const context = createContext({
                content: { firstName: 'Kari', lastName: 'Draft', isDraft: true },
                responses: [token(), accepted(), token(), job('Failed', {
                    validationResults: [{ severity: 'Error', message: 'Invalid national id', jsonPath: '$.personIds[0].id', value: '01019012345' }]
                })]
            });
            await assert.rejects(CreateEmployee.receive(context), (err) => err instanceof CancelError
                && /job-1/.test(err.message) && /Invalid national id \(\$\.personIds\[0\]\.id\)/.test(err.message)
                && !err.message.includes('01019012345'));
            assert.strictEqual(context.sent.length, 0);
        });

        it('continues with a one-minute timeout while the job runs, and finishes from the timeout', async () => {

            const running = Array.from({ length: lib.JOB_INLINE_WAITS_MS.length }, () => job('InProgress'));
            const context = createContext({
                content: { firstName: 'Kari', lastName: 'Draft', isDraft: true },
                responses: [token(), accepted(), token(), ...running]
            });
            await CreateEmployee.receive(context);
            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.timeouts.length, 1);
            assert.strictEqual(context.timeouts[0].ms, 60 * 1000);
            const { vismaJob } = context.timeouts[0].payload;
            assert.strictEqual(vismaJob.url, JOB_URL);
            assert.strictEqual(vismaJob.id, 'job-1');
            assert(vismaJob.deadline > Date.now());

            const later = createContext({
                messages: { timeout: { content: context.timeouts[0].payload } },
                // the read token of the first run is cached
                responses: [job('Done', { artifactId: 'emp-9' }), { data: employee() }]
            });
            await CreateEmployee.receive(later);
            assert.strictEqual(later.sent[0].payload.id, 'emp-9');
            assert.strictEqual(apiRequests(later).filter(item => item.method === 'POST').length, 0);
        });

        it('fails with the job ID when the job is still running at the deadline', async () => {

            const context = createContext({
                messages: { timeout: { content: { vismaJob: { url: JOB_URL, id: 'job-1', deadline: Date.now() - 1, echo: {} } } } },
                responses: [token(), job('InProgress')]
            });
            await assert.rejects(CreateEmployee.receive(context), (err) => err instanceof CancelError
                && /job job-1/.test(err.message) && /GET \/employees\/jobs\/job-1/.test(err.message));
            assert.strictEqual(context.timeouts.length, 0);
        });

        it('does not repeat a write on 5xx and does not let the engine retry it', async () => {

            const context = createContext({
                content: { firstName: 'Kari', lastName: 'Draft', isDraft: true },
                responses: [token(), httpError(503, { title: 'Service Unavailable' })]
            });
            await assert.rejects(CreateEmployee.receive(context), (err) => err instanceof CancelError
                && /may have accepted the change/.test(err.message));
            assert.strictEqual(apiRequests(context).length, 1);
        });

        it('still retries a write refused with 429', async () => {

            const context = createContext({
                content: { firstName: 'Kari', lastName: 'Draft', isDraft: true },
                responses: [token(), httpError(429, {}), accepted(), token(), job('Succeeded', { artifactId: 'emp-9' }), { data: employee() }]
            });
            await CreateEmployee.receive(context);
            assert.strictEqual(apiRequests(context).filter(item => item.method === 'POST').length, 2);
            assert.strictEqual(context.sent[0].payload.id, 'emp-9');
        });

        it('turns an error after the job was accepted into a CancelError, so the change is not submitted twice', async () => {

            const context = createContext({
                content: { firstName: 'Kari', lastName: 'Draft', isDraft: true },
                responses: [token(), accepted(), token(), job('Succeeded', { artifactId: 'emp-9' }),
                    httpError(500, {}), httpError(500, {}), httpError(500, {})]
            });
            await assert.rejects(CreateEmployee.receive(context),
                (err) => err instanceof CancelError && /job-1/.test(err.message));
        });

        it('refuses a job link to another host', async () => {

            const context = createContext({
                content: { firstName: 'Kari', lastName: 'Draft', isDraft: true },
                responses: [token(), accepted('https://evil.example.com/v2/employees/jobs/job-1')]
            });
            await assert.rejects(CreateEmployee.receive(context), /must target/);
        });
    });

    describe('Update Employee', () => {

        it('merges only the changed fields into the record read with its ETag, and retries once on 412', async () => {

            const context = createContext({
                content: { employeeId: 'emp-9', lastName: 'Renamed', email: 'kari@example.no', payslipInEnglish: 'true' },
                responses: [
                    token('read'),
                    { headers: { etag: '"1"' }, data: employee() },
                    token('write'),
                    httpError(412, {}),
                    { headers: { ETag: '"2"' }, data: employee({ number: 'E2E-2' }) },
                    accepted(),
                    job('Succeeded', { artifactId: 'emp-9' }),
                    { data: employee({ personNames: [{ firstName: 'Kari', lastName: 'Renamed' }] }) }
                ]
            });
            await UpdateEmployee.receive(context);

            const puts = apiRequests(context).filter(item => item.method === 'PUT');
            assert.strictEqual(puts.length, 2);
            assert.strictEqual(puts[0].headers['If-Match'], '"1"');
            assert.strictEqual(puts[1].headers['If-Match'], '"2"');
            assert.strictEqual(puts[1].headers['Content-Type'], lib.EMPLOYEE_MEDIA_TYPE);
            const body = puts[1].data;
            assert.strictEqual(body.number, 'E2E-2');
            assert.deepStrictEqual(body.personNames, [
                { firstName: 'Kari', lastName: 'Old', activeEnd: '2020-01-01' },
                { firstName: 'Kari', lastName: 'Renamed' }
            ]);
            assert.deepStrictEqual(body.emails, [{ type: 'Private', address: 'kari@private.no' }, { type: 'Business', address: 'kari@example.no' }]);
            assert.strictEqual(body.payslipInEnglish, true);
            assert.deepStrictEqual(body.personIds, [{ typeOfId: 'DNumber', id: '64097297175' }]);
            assert.deepStrictEqual(body.salaryPaymentMethod, { paymentType: 'bank', localBankAccount: '86011117947' });
            for (const key of lib.EMPLOYEE_READ_ONLY) {
                assert(!(key in body), key + ' must not be sent');
            }
            assert.strictEqual(context.sent[0].payload.lastName, 'Renamed');
        });

        it('fails on a second 412', async () => {

            const context = createContext({
                content: { employeeId: 'emp-9', lastName: 'Renamed' },
                responses: [token(), { headers: { etag: '1' }, data: employee() }, token(), httpError(412, {}),
                    { headers: { etag: '2' }, data: employee() }, httpError(412, {})]
            });
            await assert.rejects(UpdateEmployee.receive(context),
                (err) => err instanceof CancelError && err.status === 412);
        });

        it('requires a change', async () => {

            const context = createContext({ content: { employeeId: 'emp-9' } });
            await assert.rejects(UpdateEmployee.receive(context), /at least one field/);
        });
    });

    describe('Delete Draft Employee', () => {

        it('refuses an employee that is not a draft without sending DELETE', async () => {

            const context = createContext({
                content: { employeeId: 'emp-9' },
                responses: [token(), { headers: { etag: '1' }, data: employee({ isDraft: false }) }]
            });
            await assert.rejects(DeleteDraftEmployee.receive(context), /not a draft/);
            assert.strictEqual(apiRequests(context).filter(item => item.method === 'DELETE').length, 0);
        });

        it('deletes a draft with If-Match and outputs an empty object', async () => {

            const context = createContext({
                content: { employeeId: 'emp-9' },
                responses: [token(), { headers: { etag: '"7"' }, data: employee() }, token(), { status: 202, headers: {}, data: '' }]
            });
            await DeleteDraftEmployee.receive(context);
            const del = apiRequests(context).find(item => item.method === 'DELETE');
            assert.strictEqual(del.headers['If-Match'], '"7"');
            assert.deepStrictEqual(context.sent, [{ payload: {}, port: 'out' }]);
        });
    });

    describe('positions', () => {

        it('changes a timeline value from the change date, or corrects the current value', () => {

            const timeline = [{ value: 80, activeEnd: '2025-12-31' }, { value: 90, activeStart: '2026-01-01' }, { value: 95, activeStart: '2027-06-01' }];
            assert.deepStrictEqual(lib.setTimelineValue(timeline, 100, { changeDate: '2027-01-01', day: '2026-12-16' }), [
                { value: 80, activeEnd: '2025-12-31' },
                { value: 90, activeStart: '2026-01-01', activeEnd: '2026-12-31' },
                { value: 100, activeStart: '2027-01-01' }
            ]);
            assert.deepStrictEqual(lib.setTimelineValue(timeline, 100, { day: '2026-12-16' })[1], { value: 100, activeStart: '2026-01-01' });
            assert.deepStrictEqual(lib.setTimelineValue(undefined, 'fast', { day: '2026-12-16' }), [{ value: 'fast' }]);
        });

        it('ends a position only with an end reason, and keeps the rest of the position', () => {

            const position = { id: 'pos-1', employeeId: 'emp-9', activeStart: '2021-01-01', salaryInformation: [{ monthlySalary: '1000' }], tags: ['t1'] };
            assert.throws(() => UpdatePosition.mergePosition({ CancelError }, position, { activeEnd: '2026-12-31' }), /End Reason is required/);
            const body = UpdatePosition.mergePosition({ CancelError }, position, {
                activeEnd: '2026-12-31', positionEndReason: 'arbeidstakerHarSagtOppSelv', tagIds: ['t2']
            });
            assert.deepStrictEqual(body, {
                activeStart: '2021-01-01', activeEnd: '2026-12-31', positionEndReason: 'arbeidstakerHarSagtOppSelv',
                salaryInformation: [{ monthlySalary: '1000' }], tags: ['t2']
            });
        });

        it('finds the positions newest first, marks the current one and outputs no salary', async () => {

            const positions = [
                { id: 'pos-old', activeStart: '2015-01-01', activeEnd: '2019-12-31', typeOfWork: [{ value: '1111111' }] },
                { id: 'pos-1', activeStart: '2020-01-01', partTimeFactors: [{ value: 80 }], salaryInformation: [{ monthlySalary: '1000' }] }
            ];
            const context = createContext({ content: { employeeId: 'emp-9', outputType: 'array' }, responses: [token(), { data: positions }] });
            await FindPositions.receive(context);
            const { result } = context.sent[0].payload;
            assert.deepStrictEqual(result.map(item => [item.id, item.isCurrent, item.isActive]), [['pos-1', true, true], ['pos-old', false, false]]);
            assert.strictEqual(result[0].partTimeFactor, 80);
            assert.strictEqual(result[1].typeOfWork, '1111111');
            assert(!JSON.stringify(result).includes('1000'));
            assert.strictEqual(apiRequests(context)[0].url, lib.API_BASE_URL + '/employees/emp-9/positions');
        });

        it('sends notFound for an employee without positions', async () => {

            const context = createContext({ content: { employeeId: 'emp-9', outputType: 'array' }, responses: [token(), { data: [] }] });
            await FindPositions.receive(context);
            assert.deepStrictEqual(context.sent, [{ payload: {}, port: 'notFound' }]);
        });

        it('creates a position on the positions job and outputs it', async () => {

            const context = createContext({
                content: { employeeId: 'emp-9', positionStart: TODAY, typeOfWork: '2511101' },
                responses: [token(), accepted('/v2/employees/emp-9/positions/jobs/job-2'), token(),
                    job('Succeeded', { artifactId: 'pos-2' }),
                    { data: { id: 'pos-2', activeStart: TODAY, typeOfWork: [{ value: '2511101' }] } },
                    { data: [{ id: 'pos-2', activeStart: TODAY }] }]
            });
            await CreatePosition.receive(context);
            const calls = apiRequests(context);
            assert.strictEqual(calls[0].url, lib.API_BASE_URL + '/employees/emp-9/positions');
            assert.deepStrictEqual(calls[0].data, { activeStart: TODAY, typeOfWork: [{ value: '2511101' }] });
            assert.strictEqual(calls[1].url, lib.API_BASE_URL + '/employees/emp-9/positions/jobs/job-2');
            assert.strictEqual(context.sent[0].payload.id, 'pos-2');
            assert.strictEqual(context.sent[0].payload.isCurrent, true);
        });
    });

    describe('Get Company Settings', () => {

        it('outputs the values in effect and no bank accounts', () => {

            const settings = GetCompanySettings.toCompanySettings({
                tenantId: 't1',
                companyInformation: { companyStartDate: '2018-01-01', normalHoursExHolidays: [{ value: 1749, activeEnd: '2020-03-31' }, { value: 1750, activeStart: '2020-04-01' }] },
                paymentInformation: { bankSalaryAccounts: [{ value: '25115394994' }] },
                features: { setOfAccount: false }
            }, '2026-12-16');
            assert.strictEqual(settings.normalHoursExHolidays, 1750);
            assert.deepStrictEqual(settings.features, { setOfAccount: false });
            assert(!JSON.stringify(settings).includes('25115394994'));
        });
    });

    describe('webhook route', () => {

        const SECRET = 'signature-key-from-the-portal';
        const h = { response: () => ({ code: (statusCode) => ({ statusCode }) }) };
        const sign = (body, secret = SECRET) => crypto.createHmac('sha256', secret).update(body).digest('base64');
        const pluginContext = (config = { webhookSecret: SECRET }) => {
            const context = { config, delivered: [], logs: [] };
            context.log = (...args) => context.logs.push(args);
            context.triggerListeners = async (event) => context.delivered.push(event);
            return context;
        };
        const body = Buffer.from(JSON.stringify({
            tenantId: 'TENANT-A',
            employees: [{ id: 'emp-9', isDeleted: false, actionDate: '2026-12-16T08:19:59Z', extra: 'x' }]
        }));

        it('delivers a signed event to the listeners of its tenant only', async () => {

            const context = pluginContext();
            const res = await routes.webhookHandler(context, { payload: body, headers: { 'x-vwd-signature-v1': sign(body) } }, h);
            assert.strictEqual(res.statusCode, 200);
            assert.deepStrictEqual(context.delivered, [{
                eventName: 'EMPLOYEE_CHANGED:tenant-a',
                payload: { tenantId: 'TENANT-A', employees: [{ id: 'emp-9', isDeleted: false, actionDate: '2026-12-16T08:19:59Z' }] }
            }]);
            assert.strictEqual(lib.employeeChangedEvent('tenant-a'), context.delivered[0].eventName);
        });

        it('refuses a wrong or missing signature, and everything without a configured key', async () => {

            for (const [context, headers] of [
                [pluginContext(), { 'x-vwd-signature-v1': sign(body, 'another-key') }],
                [pluginContext(), {}],
                [pluginContext({}), { 'x-vwd-signature-v1': sign(body) }]
            ]) {
                const res = await routes.webhookHandler(context, { payload: body, headers }, h);
                assert.strictEqual(res.statusCode, 401);
                assert.strictEqual(context.delivered.length, 0);
            }
        });

        it('delivers nothing for an event without a tenant', async () => {

            const noTenant = Buffer.from(JSON.stringify({ employees: [{ id: 'emp-9' }] }));
            const context = pluginContext();
            const res = await routes.webhookHandler(context, { payload: noTenant, headers: { 'X-VWD-Signature-V1': sign(noTenant) } }, h);
            assert.strictEqual(res.statusCode, 200);
            assert.strictEqual(context.delivered.length, 0);
        });
    });

    describe('Employee Changed (webhook)', () => {

        it('registers the listener of the account tenant after reading the baseline', async () => {

            const context = createContext({ responses: [token(), { data: { data: [{ id: 'emp-1' }, { id: 'emp-2' }] } }] });
            await EmployeeChanged.start(context);
            assert.deepStrictEqual(context.state, { known: ['emp-1', 'emp-2'] });
            assert.deepStrictEqual(context.listeners, [{ name: 'EMPLOYEE_CHANGED:tenant-a', params: {} }]);
            const params = apiRequests(context)[0].params;
            assert.strictEqual(params.fields, '(id,lastChange)');
            assert.strictEqual(params.embed, undefined);
        });

        it('reports new, updated and deleted employees once each', async () => {

            const payload = { tenantId: 'tenant-a', employees: [
                { id: 'emp-1', isDeleted: false, actionDate: '2026-12-16T08:00:00Z' },
                { id: 'emp-new', isDeleted: false, actionDate: '2026-12-16T08:01:00Z' },
                { id: 'emp-2', isDeleted: true, actionDate: '2026-12-16T08:02:00Z' },
                { id: 'emp-1', isDeleted: false, actionDate: '2026-12-16T08:00:00Z' }
            ] };
            const context = createContext({
                messages: { webhook: { content: { data: payload } } },
                state: { known: ['emp-1', 'emp-2'] },
                responses: [token(), { data: employee({ id: 'emp-1', isDraft: false }) }, { data: employee({ id: 'emp-new', isDraft: false }) }]
            });
            await EmployeeChanged.receive(context);
            assert.deepStrictEqual(context.sent.map(item => [item.payload.id, item.payload.changeType]),
                [['emp-1', 'updated'], ['emp-new', 'created'], ['emp-2', 'deleted']]);
            assert.deepStrictEqual(context.state.known.sort(), ['emp-1', 'emp-new']);
            assert.strictEqual(context.responded, true);
            assert(!JSON.stringify(context.sent).includes('64097297175'));
        });

        it('honours the Events property and skips drafts', async () => {

            const payload = { tenantId: 'tenant-a', employees: [
                { id: 'emp-1', actionDate: 'a' }, { id: 'emp-draft', actionDate: 'b' }, { id: 'emp-2', isDeleted: true, actionDate: 'c' }
            ] };
            const context = createContext({
                messages: { webhook: { content: { data: payload } } },
                properties: { events: 'created' },
                state: { known: [] },
                responses: [token(), { data: employee({ id: 'emp-1', isDraft: false }) }, { data: employee({ id: 'emp-draft' }) }]
            });
            await EmployeeChanged.receive(context);
            assert.deepStrictEqual(context.sent.map(item => item.payload.id), ['emp-1']);
            assert.deepStrictEqual(context.state.known, ['emp-1']);
        });
    });

    describe('Employee Changed (polling)', () => {

        const changed = (id, lastChange) => ({ id, lastChange, isDraft: false, personNames: [{ firstName: 'A', lastName: id }] });
        const pageOf = (list) => ({ data: { data: list } });

        it('reports a changed and a new employee once, from the day before the last tick', async () => {

            const state = { known: ['emp-1', 'emp-2'], seen: { 'emp-2': '2026-12-15T10:00:00Z' }, day: '2026-12-15' };
            const context = createContext({
                responses: [token(), pageOf([changed('emp-1', '2026-12-16T07:00:00Z'), changed('emp-2', '2026-12-15T10:00:00Z'), changed('emp-3', '2026-12-16T06:00:00Z')])]
            });
            const result = await EmployeeChangedPolling.poll(context, state, { events: 'all' }, '2026-12-16');
            assert.strictEqual(apiRequests(context)[0].params.fromLastChangedDate, '2026-12-14');
            assert.deepStrictEqual(result.outputs.map(item => [item.id, item.changeType]), [['emp-3', 'created'], ['emp-1', 'updated']]);
            assert.strictEqual(result.outputs[0].actionDate, '2026-12-16T06:00:00Z');
            assert.deepStrictEqual(result.state.seen, {
                'emp-1': '2026-12-16T07:00:00Z', 'emp-2': '2026-12-15T10:00:00Z', 'emp-3': '2026-12-16T06:00:00Z'
            });
            assert.strictEqual(result.state.day, '2026-12-16');

            const again = createContext({ responses: [pageOf([changed('emp-1', '2026-12-16T07:00:00Z')])] });
            const next = await EmployeeChangedPolling.poll(again, result.state, { events: 'all' }, '2026-12-16');
            assert.deepStrictEqual(next.outputs, []);
        });

        it('keeps the state on an empty answer while it knows changes', async () => {

            const state = { known: ['emp-1'], seen: { 'emp-1': '2026-12-16T07:00:00Z' }, day: '2026-12-16' };
            const context = createContext({ responses: [token(), pageOf([])] });
            assert.strictEqual(await EmployeeChangedPolling.poll(context, state, { events: 'all' }, '2026-12-16'), null);
        });

        it('takes the baseline at start, so the first tick does not report earlier changes', async () => {

            const context = createContext({ responses: [token(), pageOf([changed('emp-1', TODAY + 'T07:00:00Z'), changed('emp-2', '2020-01-01T00:00:00Z')])] });
            await EmployeeChangedPolling.start(context);
            assert.deepStrictEqual(context.state.known, ['emp-1', 'emp-2']);
            assert.deepStrictEqual(context.state.seen, { 'emp-1': TODAY + 'T07:00:00Z' });

            const tick = createContext({ state: context.state, responses: [pageOf([changed('emp-1', TODAY + 'T07:00:00Z')])] });
            await EmployeeChangedPolling.tick(tick);
            assert.strictEqual(tick.sent.length, 0);
        });

        it('test() emits the most recently changed employee and refuses the created-only filter', async () => {

            const context = createContext({
                responses: [token(), pageOf([changed('emp-1', TODAY + 'T07:00:00Z'), changed('emp-2', TODAY + 'T09:00:00Z')])]
            });
            await EmployeeChangedPolling.test(context);
            assert.deepStrictEqual([context.sent[0].payload.id, context.sent[0].payload.changeType], ['emp-2', 'updated']);
            assert.strictEqual(context.state.known, undefined);

            await assert.rejects(EmployeeChangedPolling.test(createContext({ properties: { events: 'created' } })), CancelError);
        });
    });
});
