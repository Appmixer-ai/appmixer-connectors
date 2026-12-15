'use strict';

const assert = require('assert');

const lib = require('../../lib');
const auth = require('../../auth');
const FindEmployees = require('../../core/FindEmployees/FindEmployees');
const GetEmployee = require('../../core/GetEmployee/GetEmployee');
const ListGroups = require('../../core/ListGroups/ListGroups');
const ListTaxUnits = require('../../core/ListTaxUnits/ListTaxUnits');
const ListEmployees = require('../../core/ListEmployees/ListEmployees');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');

class CancelError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CancelError';
    }
}

const TODAY = lib.today();
const YESTERDAY = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);
const LAST_YEAR = (Number(TODAY.slice(0, 4)) - 1) + TODAY.slice(4);
const NEXT_YEAR = (Number(TODAY.slice(0, 4)) + 1) + TODAY.slice(4);

const tokenResponse = (token = 'token-1') => ({ data: { access_token: token, expires_in: 3600, token_type: 'Bearer' } });

const httpError = (status, data, headers = {}) => {
    const err = new Error('Request failed with status code ' + status);
    err.response = { status, headers, data };
    return err;
};

const KEY_A = 'key-a-0123456789abcdef';
const KEY_B = 'key-b-0123456789abcdef';
const TENANT_KEYS = JSON.stringify({ 'TENANT-A': KEY_A, 'tenant-b': KEY_B, 'tenant-weak': 'short' });
const CONFIG = { clientId: 'isv_appmixer_test', clientSecret: 'secret-1', tenantKeys: TENANT_KEYS };
const KEYS = { 'tenant-a': KEY_A, 'tenant-b': KEY_B };

// Responses are consumed in order; an Error makes httpRequest reject with it.
const createContext = ({ content = {}, properties = {}, responses = [], tenantId = 'tenant-a', connectionKey, config } = {}) => {

    const cache = new Map();
    const context = {
        auth: { tenantId, connectionKey: connectionKey === undefined ? KEYS[tenantId] : connectionKey },
        config: config || CONFIG,
        properties,
        componentId: 'component-1',
        flowDescriptor: { 'component-1': { label: 'Find' } },
        messages: { in: { content } },
        CancelError,
        requests: [],
        sent: [],
        logs: [],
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
        async sendJson(payload, port) {
            context.sent.push({ payload, port });
        },
        async log(entry) {
            context.logs.push(entry);
        },
        async lock() {
            return { unlock() {} };
        },
        staticCache: {
            async get(key) { return cache.get(key); },
            async set(key, value) { cache.set(key, value); }
        }
    };
    return context;
};

const employee = (overrides = {}) => ({
    id: 'emp-1',
    number: '001',
    isDraft: false,
    personNames: [
        { firstName: 'Kari', lastName: 'Olsen', activeEnd: YESTERDAY },
        { firstName: 'Kari', lastName: 'Nordmann', activeStart: TODAY }
    ],
    personIds: [{ type: 'NationalId', value: '01019012345' }],
    emails: [{ type: 'Private', address: 'kari@private.no' }, { type: 'Business', address: 'Kari.Nordmann@example.no' }],
    address: { streetName: 'Karenslyst Allé 56', cityName: 'Oslo', zipCode: '0277', countryCode: 'NO' },
    additionalAccounts: [{ accountNumber: '12345678903' }],
    taxInformation: { taxPercentage: 33 },
    externalIds: [{ key: 'LegacyEmployeeId', value: 'E-1001' }],
    lastChange: '2026-12-01T08:30:00Z',
    _embedded: {
        positions: [
            {
                id: 'pos-old',
                activeStart: '2015-01-01',
                activeEnd: LAST_YEAR,
                manager: 'mgr-old',
                taxUnitIds: [{ value: 'tu-old' }]
            },
            {
                id: 'pos-1',
                activeStart: '2021-03-01',
                activeEnd: null,
                manager: 'mgr-1',
                typeOfWork: [{ value: '2511101' }],
                taxUnitIds: [{ value: 'tu-old', activeEnd: YESTERDAY }, { value: 'tu-1', activeStart: TODAY }],
                accountingDimensions: [
                    { dimension: 'Avdeling', dimensionValues: [{ value: '100', activeEnd: YESTERDAY }, { value: '200', activeStart: TODAY }] },
                    { dimension: 'Prosjekt', dimensionValues: [{ value: 'P7' }] }
                ],
                tags: ['tag-1'],
                salaryInformation: [{ value: 650000 }]
            }
        ]
    },
    ...overrides
});

const page = (employees, nextToken) => ({ data: { cursor: nextToken ? { nextToken } : null, data: employees } });

describe('vismahrm', () => {

    beforeEach(() => {
        lib.clearTokenCache();
    });

    describe('tokens', () => {

        it('requests a token per tenant with tenant_id and the read scope, and caches it', async () => {

            const contextA = createContext({ responses: [tokenResponse('token-a'), page([]), page([])] });
            await lib.request(contextA, { path: '/employees' });
            await lib.request(contextA, { path: '/employees' });
            assert.strictEqual(contextA.requests.length, 3, 'one token request for two API calls');
            const body = new URLSearchParams(contextA.requests[0].data);
            assert.strictEqual(contextA.requests[0].url, 'https://connect.visma.com/connect/token');
            assert.strictEqual(body.get('grant_type'), 'client_credentials');
            assert.strictEqual(body.get('tenant_id'), 'tenant-a');
            assert.strictEqual(body.get('scope'), 'visma_net_employee:employees:read');
            assert.strictEqual(body.get('client_id'), 'isv_appmixer_test');
            assert.strictEqual(contextA.requests[1].headers.Authorization, 'Bearer token-a');

            const contextB = createContext({ tenantId: 'tenant-b', responses: [tokenResponse('token-b'), page([])] });
            await lib.request(contextB, { path: '/employees' });
            assert.strictEqual(new URLSearchParams(contextB.requests[0].data).get('tenant_id'), 'tenant-b');
            assert.strictEqual(contextB.requests[1].headers.Authorization, 'Bearer token-b');
        });

        it('renews the token once on 401', async () => {

            const context = createContext({
                responses: [tokenResponse('old'), httpError(401, {}), tokenResponse('new'), page([])]
            });
            await lib.request(context, { path: '/employees' });
            assert.strictEqual(context.requests.length, 4);
            assert.strictEqual(context.requests[3].headers.Authorization, 'Bearer new');
        });

        it('does not renew twice: a second 401 is an error', async () => {

            const context = createContext({
                responses: [tokenResponse('old'), httpError(401, {}), tokenResponse('new'), httpError(401, { title: 'Unauthorized' })]
            });
            await assert.rejects(() => lib.request(context, { path: '/employees' }), /Visma HR API error \(401\)/);
            assert.strictEqual(context.requests.length, 4);
        });

        it('explains a pending scope and never puts the secret in the message', async () => {

            const context = createContext({
                responses: [httpError(400, { error: 'invalid_scope' })]
            });
            await assert.rejects(() => lib.getAccessToken(context), (err) => {
                assert.ok(err instanceof CancelError);
                assert.match(err.message, /invalid_scope/);
                assert.match(err.message, /authorised the app/);
                assert.ok(!err.message.includes('secret-1'));
                return true;
            });
        });

        it('refuses a tenant without its connection key and requests no token', async () => {

            const cases = [
                { tenantId: 'tenant-a', connectionKey: KEY_B },
                { tenantId: 'tenant-b', connectionKey: KEY_A },
                { tenantId: 'tenant-c', connectionKey: KEY_A },
                { tenantId: 'tenant-weak', connectionKey: 'short' },
                { tenantId: 'tenant-a', connectionKey: KEY_A + 'x' }
            ];
            for (const item of cases) {
                const context = createContext({ ...item, responses: [tokenResponse()] });
                await assert.rejects(() => lib.request(context, { path: '/employees' }), (err) => {
                    assert.ok(err instanceof CancelError);
                    assert.match(err.message, /do not match a Visma tenant connected/);
                    assert.ok(!err.message.includes(KEY_A) && !err.message.includes(KEY_B));
                    return true;
                });
                assert.strictEqual(context.requests.length, 0, JSON.stringify(item));
            }
        });

        it('requires the connection key', async () => {

            const context = createContext({ connectionKey: '' });
            await assert.rejects(() => lib.getAccessToken(context), /Connection Key is required/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('does not serve a cached token of the tenant to an account with a wrong key', async () => {

            const good = createContext({ responses: [tokenResponse('token-a'), page([])] });
            await lib.request(good, { path: '/employees' });
            const bad = createContext({ connectionKey: KEY_B, responses: [page([])] });
            await assert.rejects(() => lib.getAccessToken(bad), /do not match/);
            assert.strictEqual(bad.requests.length, 0);
        });

        it('matches the tenant ID case-insensitively and accepts tenantKeys as an object', async () => {

            const context = createContext({
                tenantId: ' Tenant-A ',
                connectionKey: ' ' + KEY_A + ' ',
                config: { ...CONFIG, tenantKeys: { 'tenant-a': KEY_A } },
                responses: [tokenResponse('token-a')]
            });
            assert.strictEqual(await lib.getAccessToken(context), 'token-a');
            assert.strictEqual(new URLSearchParams(context.requests[0].data).get('tenant_id'), 'Tenant-A');
        });

        it('fails closed when tenantKeys is missing or not a JSON object', async () => {

            for (const tenantKeys of [undefined, '', 'not json', '["tenant-a"]', '{}']) {
                const context = createContext({ config: { ...CONFIG, tenantKeys } });
                await assert.rejects(() => lib.getAccessToken(context), tenantKeys === '{}' ? /do not match/ : /set tenantKeys/);
                assert.strictEqual(context.requests.length, 0);
            }
        });

        it('fails without the service configuration', async () => {

            const context = createContext({ config: {} });
            await assert.rejects(() => lib.getAccessToken(context), /service configuration of appmixer:vismahrm/);
            assert.strictEqual(context.requests.length, 0);
        });
    });

    describe('errors and retries', () => {

        let originalSleep;
        const waits = [];

        beforeEach(() => {
            originalSleep = lib.sleep;
            waits.length = 0;
            lib.sleep = async (ms) => { waits.push(ms); };
        });

        afterEach(() => {
            lib.sleep = originalSleep;
        });

        it('retries 429 honouring Retry-After', async () => {

            const context = createContext({
                responses: [tokenResponse(), httpError(429, {}, { 'Retry-After': '3' }), page([])]
            });
            await lib.request(context, { path: '/employees' });
            assert.deepStrictEqual(waits, [3000]);
        });

        it('retries 5xx at most twice', async () => {

            const context = createContext({
                responses: [tokenResponse(), httpError(503, {}), httpError(502, {}), httpError(500, { title: 'Internal' })]
            });
            await assert.rejects(() => lib.request(context, { path: '/employees' }), (err) => {
                assert.ok(!(err instanceof CancelError), '5xx stays retryable for the engine');
                return true;
            });
            assert.deepStrictEqual(waits, [1000, 2000]);
        });

        it('does not retry 4xx and maps the RFC 7807 problem', async () => {

            const context = createContext({
                responses: [tokenResponse(), httpError(400, {
                    title: 'Validation failed', detail: 'page-size must be between 1 and 200', status: 400, correlationId: 'C-1'
                })]
            });
            await assert.rejects(() => lib.request(context, { path: '/employees' }), (err) => {
                assert.ok(err instanceof CancelError);
                assert.strictEqual(err.message,
                    'Visma HR API error (400): Validation failed: page-size must be between 1 and 200 (correlation ID C-1)');
                assert.ok(!err.message.includes('Bearer'));
                return true;
            });
            assert.deepStrictEqual(waits, []);
        });
    });

    describe('timelines and field minimisation', () => {

        it('outputs the values active today and nothing sensitive', () => {

            const record = lib.toEmployeeRecord(employee(), TODAY);
            assert.strictEqual(record.lastName, 'Nordmann');
            assert.strictEqual(record.email, 'Kari.Nordmann@example.no');
            assert.strictEqual(record.positionId, 'pos-1');
            assert.strictEqual(record.isActive, true);
            assert.strictEqual(record.taxUnitId, 'tu-1');
            assert.strictEqual(record.managerId, 'mgr-1');
            assert.strictEqual(record.typeOfWork, '2511101');
            assert.strictEqual(record.employmentStart, '2021-03-01');
            assert.deepStrictEqual(record.accountingDimensions, [
                { dimension: 'Avdeling', value: '200' },
                { dimension: 'Prosjekt', value: 'P7' }
            ]);
            assert.deepStrictEqual(record.tagIds, ['tag-1']);
            assert.strictEqual(record.city, 'Oslo');
            const text = JSON.stringify(record);
            for (const secret of ['01019012345', '12345678903', 'Karenslyst', 'taxPercentage', '650000', 'personIds']) {
                assert.ok(!text.includes(secret), secret + ' must not be output');
            }
            const declared = FindEmployees.ITEM_SCHEMA.properties;
            assert.deepStrictEqual(Object.keys(record).filter(key => !(key in declared)), []);
        });

        it('takes the latest position when none is active today', () => {

            const record = lib.toEmployeeRecord(employee({
                _embedded: { positions: [{ id: 'past', activeStart: '2010-01-01', activeEnd: LAST_YEAR }, { id: 'future', activeStart: NEXT_YEAR }] }
            }), TODAY);
            assert.strictEqual(record.positionId, 'future');
            assert.strictEqual(record.isActive, false);
        });

        it('falls back to the first email without a Business one', () => {

            assert.strictEqual(lib.preferredEmail([{ type: 'Private', address: 'a@b.no' }]), 'a@b.no');
            assert.strictEqual(lib.preferredEmail([]), undefined);
        });
    });

    describe('FindEmployees', () => {

        const other = employee({
            id: 'emp-2',
            number: '002',
            personNames: [{ firstName: 'Ola', lastName: 'Hansen' }],
            emails: [{ type: 'Business', address: 'ola@example.no' }],
            externalIds: [],
            _embedded: {
                positions: [{
                    id: 'pos-2',
                    activeStart: '2020-01-01',
                    taxUnitIds: [{ value: 'tu-2' }],
                    accountingDimensions: [{ dimension: 'Avdeling', dimensionValues: [{ value: '100' }] }],
                    tags: ['tag-2']
                }]
            }
        });

        it('reads one page of 200 with positions when no group filter is set', async () => {

            const context = createContext({
                content: { onlyActive: true, changedSince: '2026-11-30', outputType: 'array' },
                responses: [tokenResponse(), page([employee(), other], 'next-page')]
            });
            await FindEmployees.receive(context);
            assert.strictEqual(context.requests.length, 2, 'one page only, the cursor is not followed');
            assert.deepStrictEqual(context.requests[1].params, {
                'page-size': 200, embed: '(positions)', onlyActive: true, fromLastChangedDate: '2026-11-30'
            });
            assert.strictEqual(context.requests[1].url, 'https://api.employeecore.hrm.visma.net/v2/employees');
            assert.strictEqual(context.sent[0].payload.count, 2);
        });

        it('follows the cursor with the original query when a group filter is set', async () => {

            const context = createContext({
                content: { onlyActive: true, managerId: 'mgr-1', tagId: 'tag-2', outputType: 'array' },
                responses: [tokenResponse(), page([employee()], 'cursor-2'), page([other], 'cursor-3'), page([])]
            });
            await FindEmployees.receive(context);
            assert.strictEqual(context.requests.length, 4, 'token + three pages');
            assert.deepStrictEqual(context.requests[1].params, {
                'page-size': 200, embed: '(positions)', onlyActive: true, manager: 'mgr-1'
            });
            // Live Visma drops the positions and the page size when the cursor comes alone.
            const query = { 'page-size': 200, embed: '(positions)', onlyActive: true, manager: 'mgr-1' };
            assert.deepStrictEqual(context.requests[2].params, { ...query, cursor: 'cursor-2' });
            assert.deepStrictEqual(context.requests[3].params, { ...query, cursor: 'cursor-3' });
            // emp-2 is on the second page: one page would have missed it.
            assert.deepStrictEqual(context.sent.map(item => item.port), ['out']);
            assert.deepStrictEqual(context.sent[0].payload.result.map(item => item.id), ['emp-2']);
        });

        it('reads every page of a manager\'s team', async () => {

            const context = createContext({
                content: { onlyActive: true, managerId: 'mgr-1', outputType: 'array' },
                responses: [tokenResponse(), page([employee()], 'cursor-2'), page([other])]
            });
            await FindEmployees.receive(context);
            assert.strictEqual(context.requests.length, 3, 'token + two pages');
            assert.deepStrictEqual(context.requests[1].params, {
                'page-size': 200, embed: '(positions)', onlyActive: true, manager: 'mgr-1'
            });
            assert.deepStrictEqual(context.requests[2].params, {
                'page-size': 200, embed: '(positions)', onlyActive: true, manager: 'mgr-1', cursor: 'cursor-2'
            });
            assert.deepStrictEqual(context.sent[0].payload.result.map(item => item.id), ['emp-1', 'emp-2']);
        });

        it('reads the pages again when an employee shows up twice (the order moved), and keeps each once', async () => {

            const third = employee({ id: 'emp-3' });
            const context = createContext({
                content: { onlyActive: true, managerId: 'mgr-1', outputType: 'array' },
                responses: [
                    tokenResponse(),
                    // First pass: emp-1 twice, so emp-3 may have been skipped.
                    page([employee(), other], 'cursor-2'), page([employee()]),
                    // Second pass: a stable order.
                    page([employee(), other], 'cursor-2'), page([third])
                ]
            });
            await FindEmployees.receive(context);
            assert.strictEqual(context.requests.length, 5, 'token + two passes of two pages');
            assert.deepStrictEqual(context.sent[0].payload.result.map(item => item.id), ['emp-1', 'emp-2', 'emp-3']);
        });

        it('fails when the order moves on both passes instead of returning an incomplete group', async () => {

            const context = createContext({
                content: { tagId: 'tag-1', outputType: 'array' },
                responses: [
                    tokenResponse(),
                    page([employee(), other], 'cursor-2'), page([other]),
                    page([employee(), other], 'cursor-2'), page([employee()])
                ]
            });
            await assert.rejects(FindEmployees.receive(context), err => {
                assert.strictEqual(err.name, 'CancelError');
                assert.match(err.message, /different order/);
                return true;
            });
            assert.strictEqual(context.sent.length, 0);
        });

        it('uses the page size of the pageSize property (E2E flows) and caps the scan by it', async () => {

            const responses = [tokenResponse()];
            for (let i = 1; i <= lib.MAX_SCAN_PAGES; i++) {
                responses.push(page([employee({ id: 'emp-p' + i })], 'cursor-' + (i + 1)));
            }
            const context = createContext({ content: { tagId: 'tag-1', outputType: 'array' }, properties: { pageSize: 2 }, responses });
            await assert.rejects(FindEmployees.receive(context), /More than 100 employees match the Visma filters/);
            assert.strictEqual(context.requests[1].params['page-size'], 2);
        });

        it('ignores a pageSize property outside 1..200', async () => {

            const context = createContext({
                content: { outputType: 'array' },
                properties: { pageSize: 500 },
                responses: [tokenResponse(), page([employee()])]
            });
            await FindEmployees.receive(context);
            assert.strictEqual(context.requests[1].params['page-size'], 200);
        });

        it('fails instead of cutting the group off when the pages run past the limit', async () => {

            const responses = [tokenResponse()];
            for (let i = 1; i <= lib.MAX_SCAN_PAGES; i++) {
                responses.push(page([employee({ id: 'emp-p' + i })], 'cursor-' + (i + 1)));
            }
            const context = createContext({ content: { tagId: 'tag-1', outputType: 'object' }, responses });
            await assert.rejects(FindEmployees.receive(context), err => {
                assert.strictEqual(err.name, 'CancelError');
                assert.match(err.message, /More than 10000 employees match the Visma filters/);
                return true;
            });
            assert.strictEqual(context.requests.length, 1 + lib.MAX_SCAN_PAGES);
            assert.strictEqual(context.sent.length, 0, 'nothing is sent before every page is read');
        });

        it('stops when Visma repeats a cursor', async () => {

            const context = createContext({
                content: { tagId: 'tag-1', outputType: 'array' },
                responses: [tokenResponse(), page([employee()], 'same'), page([other], 'same')]
            });
            await FindEmployees.receive(context);
            assert.strictEqual(context.requests.length, 3);
            assert.deepStrictEqual(context.sent[0].payload.result.map(item => item.id), ['emp-1']);
        });

        it('filters the group by the accounting dimension value active today', async () => {

            const context = createContext({
                content: { dimension: 'Avdeling', dimensionValue: '100', outputType: 'array' },
                responses: [tokenResponse(), page([employee(), other])]
            });
            await FindEmployees.receive(context);
            // emp-1 was in 100 until yesterday, in 200 today.
            assert.deepStrictEqual(context.sent[0].payload.result.map(item => item.id), ['emp-2']);
        });

        it('filters by tag, tax unit, email, number, name and external ID', async () => {

            const cases = [
                [{ tagId: 'tag-1' }, ['emp-1']],
                [{ taxUnitId: 'tu-2' }, ['emp-2']],
                [{ email: 'kari@PRIVATE.no' }, ['emp-1']],
                [{ employeeNumber: '002' }, ['emp-2']],
                [{ name: 'nordm' }, ['emp-1']],
                [{ externalId: 'E-1001' }, ['emp-1']]
            ];
            for (const [filters, ids] of cases) {
                lib.clearTokenCache();
                const context = createContext({
                    content: { ...filters, outputType: 'array' },
                    responses: [tokenResponse(), page([employee(), other])]
                });
                await FindEmployees.receive(context);
                const found = context.sent[0].payload.result.map(item => item.id);
                assert.deepStrictEqual(found, ids, JSON.stringify(filters));
            }
        });

        it('sends notFound when nothing matches, and leaves onlyActive out when switched off', async () => {

            const context = createContext({
                content: { onlyActive: false, tagId: 'missing', outputType: 'first' },
                responses: [tokenResponse(), page([employee()])]
            });
            await FindEmployees.receive(context);
            assert.strictEqual(context.requests[1].params.onlyActive, undefined);
            assert.deepStrictEqual(context.sent, [{ payload: {}, port: 'notFound' }]);
        });

        it('generates the output port options without a request', async () => {

            const context = createContext({ properties: { generateOutputPortOptions: true }, content: { outputType: 'first' } });
            await FindEmployees.receive(context);
            assert.strictEqual(context.requests.length, 0);
            assert.ok(context.sent[0].payload.some(option => option.value === 'email'));
        });
    });

    describe('GetEmployee', () => {

        it('resolves the line manager', async () => {

            const manager = employee({
                id: 'mgr-1',
                number: '007',
                personNames: [{ firstName: 'Ola', lastName: 'Hansen' }],
                emails: [{ type: 'Business', address: 'ola@example.no' }]
            });
            const context = createContext({
                content: { employeeId: 'emp-1' },
                responses: [tokenResponse(), { data: employee() }, { data: manager }]
            });
            await GetEmployee.receive(context);
            assert.strictEqual(context.requests[1].url, 'https://api.employeecore.hrm.visma.net/v2/employees/emp-1');
            assert.deepStrictEqual(context.requests[1].params, { embed: '(positions)' });
            assert.strictEqual(context.requests[2].url, 'https://api.employeecore.hrm.visma.net/v2/employees/mgr-1');
            const out = context.sent[0].payload;
            assert.strictEqual(out.id, 'emp-1');
            assert.deepStrictEqual(out.manager, {
                id: 'mgr-1', number: '007', firstName: 'Ola', lastName: 'Hansen', email: 'ola@example.no', typeOfWork: '2511101'
            });
        });

        it('keeps the manager ID when the manager is gone, and skips the manager when switched off', async () => {

            const context = createContext({
                content: { employeeId: 'emp-1' },
                responses: [tokenResponse(), { data: employee() }, httpError(404, {})]
            });
            await GetEmployee.receive(context);
            assert.deepStrictEqual(context.sent[0].payload.manager, { id: 'mgr-1' });

            const without = createContext({ content: { employeeId: 'emp-1', includeManager: false }, responses: [{ data: employee() }] });
            await GetEmployee.receive(without);
            assert.strictEqual(without.sent[0].payload.manager, undefined);
        });

        it('reports a missing employee and requires the ID', async () => {

            const context = createContext({ content: { employeeId: 'nope' }, responses: [tokenResponse(), httpError(404, {})] });
            await assert.rejects(() => GetEmployee.receive(context), /Employee not found: nope/);
            await assert.rejects(() => GetEmployee.receive(createContext({ content: {} })), /Employee ID is required!/);
        });
    });

    describe('dynamic sources', () => {

        it('lists the dimensions and the values of one dimension', async () => {

            const context = createContext({ properties: { groupType: 'dimension' }, responses: [tokenResponse(), page([employee()])] });
            await ListGroups.receive(context);
            assert.deepStrictEqual(context.sent[0].payload.result.map(item => item.id), ['Avdeling', 'Prosjekt']);
            assert.strictEqual(context.requests[1].params.onlyActive, true);

            const values = createContext({
                properties: { groupType: 'dimensionValue' },
                content: { dimension: 'Avdeling' },
                responses: [page([employee()])]
            });
            await ListGroups.receive(values);
            assert.deepStrictEqual(ListGroups.toSelectArray(values.sent[0].payload), [{ label: '200 (1)', value: '200' }]);
        });

        it('collects the dimension values from every page', async () => {

            const second = employee({
                id: 'emp-9',
                _embedded: { positions: [{ id: 'pos-9', activeStart: '2020-01-01', accountingDimensions: [{ dimension: 'Avdeling', dimensionValues: [{ value: '300' }] }] }] }
            });
            const context = createContext({
                properties: { groupType: 'dimensionValue' },
                content: { dimension: 'Avdeling' },
                responses: [tokenResponse(), page([employee()], 'cursor-2'), page([second])]
            });
            await ListGroups.receive(context);
            assert.deepStrictEqual(context.requests[2].params, {
                'page-size': 200, embed: '(positions)', onlyActive: true, cursor: 'cursor-2'
            });
            assert.deepStrictEqual(context.sent[0].payload.result.map(item => item.id), ['200', '300']);
        });

        it('lists tags and tax units with the name active today', async () => {

            const tags = createContext({ properties: { groupType: 'tag' }, responses: [tokenResponse(), { data: [{ id: 'tag-1', name: 'Survey A' }] }] });
            await ListGroups.receive(tags);
            assert.deepStrictEqual(ListGroups.toSelectArray(tags.sent[0].payload), [{ label: 'Survey A', value: 'tag-1' }]);

            const units = createContext({
                responses: [{ data: [{ id: 'tu-1', names: [{ value: 'Tromsø', activeEnd: YESTERDAY }, { value: 'Oslo', activeStart: TODAY }], taxUnitNrs: [{ value: '912081818' }] }] }]
            });
            await ListTaxUnits.receive(units);
            assert.deepStrictEqual(ListTaxUnits.toSelectArray(units.sent[0].payload), [{ label: 'Oslo (912081818)', value: 'tu-1' }]);
        });

        it('returns an empty list in the inspector instead of failing, and caches', async () => {

            const failing = createContext({ properties: { isSource: true }, responses: [httpError(400, { error: 'invalid_scope' })] });
            await ListEmployees.receive(failing);
            assert.deepStrictEqual(failing.sent[0].payload, { result: [], count: 0 });

            const cached = createContext({
                properties: { isSource: true },
                responses: [tokenResponse(), page([employee()])]
            });
            await ListEmployees.receive(cached);
            await ListEmployees.receive(cached);
            assert.strictEqual(cached.requests.length, 2, 'the second call is served from the cache');
            assert.deepStrictEqual(ListEmployees.toSelectArray(cached.sent[1].payload), [{ label: 'Kari Nordmann (001)', value: 'emp-1' }]);
        });
    });

    describe('MakeApiCall', () => {

        it('resolves paths under /v2 and refuses other hosts', () => {

            const context = createContext();
            assert.strictEqual(lib.resolveApiUrl(context, '/employees'), 'https://api.employeecore.hrm.visma.net/v2/employees');
            assert.strictEqual(lib.resolveApiUrl(context, 'v2/taxUnits'), 'https://api.employeecore.hrm.visma.net/v2/taxUnits');
            assert.strictEqual(lib.resolveApiUrl(context, 'https://api.employeecore.hrm.visma.net/v2/tags'),
                'https://api.employeecore.hrm.visma.net/v2/tags');
            for (const bad of ['https://evil.example/v2/employees', '//evil.example/x', 'https://u:p@api.employeecore.hrm.visma.net/v2/x',
                'https://api.employeecore.hrm.visma.net/other']) {
                assert.throws(() => lib.resolveApiUrl(context, bad), CancelError, bad);
            }
        });

        it('sends the Designer key-value inputs and the employee media type', async () => {

            const context = createContext({
                content: {
                    url: '/employees', method: 'POST', body: '{"number":"9"}',
                    parameters: '{"page-size":"1"}', headers: '{"Authorization":"Bearer stolen","X-Test":"1"}'
                },
                responses: [tokenResponse(), { status: 202, data: { id: 'job-1' } }]
            });
            await MakeApiCall.receive(context);
            const call = context.requests[1];
            assert.deepStrictEqual(call.params, { 'page-size': '1' });
            assert.strictEqual(call.headers.Authorization, 'Bearer token-1');
            assert.strictEqual(call.headers['X-Test'], '1');
            assert.strictEqual(call.headers['Content-Type'], 'application/vnd.no.payroll.employee.V2.1+json');
            assert.deepStrictEqual(call.data, { number: '9' });
            assert.strictEqual(context.sent[0].payload.statusCode, 202);
        });
    });

    describe('auth', () => {

        it('validates with a fresh token and one employee read, and names the account by tenant', async () => {

            const context = createContext({ responses: [tokenResponse(), page([{ id: 'emp-1' }])] });
            const authContext = { ...context, tenantId: ' tenant-a ', connectionKey: KEY_A, auth: undefined };
            assert.strictEqual(await auth.definition.validate(authContext), true);
            assert.deepStrictEqual(context.requests[1].params, { 'page-size': 1, fields: '(id)' });
            assert.strictEqual(new URLSearchParams(context.requests[0].data).get('tenant_id'), 'tenant-a');
            assert.deepStrictEqual(await auth.definition.requestProfileInfo(authContext), { name: 'Visma HR tenant-a' });
        });

        it('does not validate another tenant with a known tenant ID only', async () => {

            const context = createContext({ responses: [tokenResponse(), page([{ id: 'emp-1' }])] });
            const authContext = { ...context, tenantId: 'tenant-b', connectionKey: KEY_A, auth: undefined };
            await assert.rejects(() => auth.definition.validate(authContext), /do not match/);
            const withoutKey = { ...context, tenantId: 'tenant-b', auth: undefined };
            await assert.rejects(() => auth.definition.validate(withoutKey), /Connection Key is required/);
            assert.strictEqual(context.requests.length, 0);
        });
    });
});
