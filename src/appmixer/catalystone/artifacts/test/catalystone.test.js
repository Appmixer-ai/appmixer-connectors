'use strict';

const assert = require('assert');

const lib = require('../../lib');
const auth = require('../../auth');
const FindUsers = require('../../core/FindUsers/FindUsers');
const GetUser = require('../../core/GetUser/GetUser');
const FindGroups = require('../../core/FindGroups/FindGroups');
const UpdateUserCredentials = require('../../core/UpdateUserCredentials/UpdateUserCredentials');
const FindReviews = require('../../core/FindReviews/FindReviews');
const FindProjects = require('../../core/FindProjects/FindProjects');
const CreateProject = require('../../core/CreateProject/CreateProject');
const UpdateProject = require('../../core/UpdateProject/UpdateProject');
const ListProjectCategories = require('../../core/ListProjectCategories/ListProjectCategories');
const FindRequisitions = require('../../core/FindRequisitions/FindRequisitions');
const FindPositions = require('../../core/FindPositions/FindPositions');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const ListEventTypes = require('../../core/ListEventTypes/ListEventTypes');
const NewEvent = require('../../core/NewEvent/NewEvent');

class CancelError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CancelError';
    }
}

const SECRET = 'b'.repeat(64);
const WEBHOOK_URL = 'https://api.appmixer.example/flows/flow-1/components/component-1';

const createContext = ({
    content = {}, properties = {}, state = {}, responses = [], account, webhook, headers
} = {}) => {

    const context = {
        auth: account || { clientId: 'client-1', clientSecret: 'secret-1', scope: '', token: 'token-1' },
        config: {},
        properties,
        state: { ...state },
        componentId: 'component-1',
        flowId: 'flow-1',
        messages: webhook !== undefined
            ? { webhook: { content: { data: webhook, headers: headers || {} } } }
            : { in: { content } },
        CancelError,
        requests: [],
        sent: [],
        logs: [],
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
        async log(entry) {
            this.logs.push(entry);
        },
        async lock() {
            return { async unlock() {} };
        },
        staticCache: {
            get: async key => context.cache[key],
            set: async (key, value) => {
                context.cache[key] = value;
            }
        },
        async saveState(newState) {
            this.state = { ...newState };
        },
        async loadState() {
            return this.state;
        },
        getWebhookUrl() {
            return WEBHOOK_URL;
        },
        response(body, status) {
            this.responded = { body, status: status || 200 };
        }
    };
    return context;
};

const httpError = (status, data = {}, headers = {}) => Object.assign(new Error('Request failed with status code ' + status), {
    response: { status, data, headers }
});

const query = (request) => new URL(request.url).searchParams;

const scimUser = (id, extra = {}) => ({
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
    id,
    userName: 'user.' + id,
    displayName: 'User ' + id,
    active: true,
    emails: [{ value: id + '@example.com', type: 'work', primary: true }],
    'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User': {
        division: 'Product',
        manager: { value: 'manager-1', display: 'Jane Doe' }
    },
    'urn:catalystone:params:scim:schemas:extension:hr:2.0:User': { startDate: '2024-04-15T12:00:00Z' },
    meta: { resourceType: 'User', created: '2024-04-15T12:00:00Z', lastModified: '2024-04-15T12:00:00Z' },
    ...extra
});

describe('CatalystOne', function() {

    describe('auth: client credentials token', function() {

        it('mints a token with Basic client credentials and a form-encoded body', async function() {

            const context = createContext({
                responses: [{ data: { access_token: 'jwt-1', token_type: 'Bearer', expires_in: 3600, scope: 'scim.read' } }]
            });
            Object.assign(context, { clientId: 'id-1', clientSecret: 's3cr3t', scope: ' scim.read  jobrequisition.read ' });

            const result = await auth.definition.validate(context);

            assert.deepStrictEqual(result, { token: 'jwt-1', expires: 3600 });
            assert.strictEqual(context.requests.length, 1);
            const request = context.requests[0];
            assert.strictEqual(request.method, 'POST');
            assert.strictEqual(request.url, 'https://api.catalystone.io/oauth2/token');
            assert.strictEqual(request.headers.Authorization, 'Basic ' + Buffer.from('id-1:s3cr3t').toString('base64'));
            assert.strictEqual(request.headers['Content-Type'], 'application/x-www-form-urlencoded');
            const body = new URLSearchParams(request.data);
            assert.strictEqual(body.get('grant_type'), 'client_credentials');
            assert.strictEqual(body.get('scope'), 'scim.read jobrequisition.read');
            assert.strictEqual(body.get('client_id'), null, 'credentials are not sent in the body');
            assert.strictEqual(body.get('client_secret'), null, 'credentials are not sent in the body');
        });

        it('requests no scope when Scopes is empty, and defaults the lifetime to one hour', async function() {

            const context = createContext({ responses: [{ data: { access_token: 'jwt-2' } }] });
            Object.assign(context, { clientId: 'id-1', clientSecret: 's', scope: '' });

            const result = await auth.definition.validate(context);

            assert.deepStrictEqual(result, { token: 'jwt-2', expires: 3600 });
            assert.strictEqual(new URLSearchParams(context.requests[0].data).has('scope'), false);
        });

        it('explains invalid_scope and invalid_client', async function() {

            let context = createContext({ responses: [httpError(400, { error: 'invalid_scope' })] });
            Object.assign(context, { clientId: 'id-1', clientSecret: 's', scope: 'nope' });
            await assert.rejects(auth.definition.validate(context), /invalid_scope.*client credentials flow/);

            context = createContext({ responses: [httpError(401, { error: 'invalid_client' })] });
            Object.assign(context, { clientId: 'id-1', clientSecret: 'wrong' });
            await assert.rejects(auth.definition.validate(context), /HTTP 401.*Check the Client ID and Client Secret/);
        });

        it('fails without an access token in the response', async function() {

            const context = createContext({ responses: [{ data: { token_type: 'Bearer' } }] });
            Object.assign(context, { clientId: 'id-1', clientSecret: 's' });
            await assert.rejects(auth.definition.validate(context), /did not return an access token/);
        });

        it('components reuse the token the engine cached on the account instead of minting one', async function() {

            const context = createContext({
                content: { userId: 'u1' },
                responses: [{ data: scimUser('u1') }]
            });
            await GetUser.receive(context);

            assert.strictEqual(context.requests.length, 1);
            assert.strictEqual(context.requests[0].url, 'https://api.catalystone.io/provisioning/scim/Users/u1');
            assert.strictEqual(context.requests[0].headers.Authorization, 'Bearer token-1');
        });

        it('names the account by an abbreviated client ID', function() {

            assert.strictEqual(
                auth.definition.accountNameFromProfileInfo({ clientId: '9f2af89d-4ce8-4b33-8b7f-35a7f2bb6f5a' }),
                'CatalystOne client 9f2a…6f5a'
            );
        });
    });

    describe('lib.request: throttling and errors', function() {

        it('waits for Retry-After on 429 and retries', async function() {

            this.timeout(5000);
            const context = createContext({
                responses: [httpError(429, {}, { 'retry-after': '1' }), { data: { ok: true } }]
            });

            const { data } = await lib.request(context, { path: '/webhooks/eventTypes' });

            assert.deepStrictEqual(data, { ok: true });
            assert.strictEqual(context.requests.length, 2);
        });

        it('fails a quota 403 with a long Retry-After as a retryable error, without waiting', async function() {

            const context = createContext({ responses: [httpError(403, {}, { 'Retry-After': '3600' })] });

            await assert.rejects(lib.request(context, { path: '/webhooks/eventTypes' }), (err) => {
                assert.ok(!(err instanceof CancelError), 'the engine must be able to retry it later');
                assert.match(err.message, /quota exceeded \(HTTP 403\), retry after 3600 seconds/);
                return true;
            });
            assert.strictEqual(context.requests.length, 1);
        });

        it('turns a permission 403 (no Retry-After) into a CancelError with the problem detail', async function() {

            const context = createContext({
                responses: [httpError(403, { type: 'https://api.catalystone.com/problems/missing-scope', title: 'Forbidden', detail: 'Missing scope' })]
            });

            await assert.rejects(lib.request(context, { path: '/job-requisition/positions' }), (err) => {
                assert.ok(err instanceof CancelError);
                assert.match(err.message, /HTTP 403\): Forbidden - Missing scope/);
                assert.match(err.message, /grants the scope/);
                return true;
            });
            assert.strictEqual(context.requests.length, 1);
        });

        it('keeps server errors retryable', async function() {

            const context = createContext({ responses: [httpError(503, { title: 'Unavailable' })] });

            await assert.rejects(lib.request(context, { path: '/x' }), (err) => {
                assert.ok(!(err instanceof CancelError));
                assert.match(err.message, /HTTP 503/);
                return true;
            });
        });

        it('sends array parameters as repeated query parameters', function() {

            const url = lib.buildUrl('/job-requisition/requisitions', { status: ['DRAFT', 'APPROVED'], page: 1, empty: '' });
            assert.strictEqual(url, 'https://api.catalystone.io/job-requisition/requisitions?status=DRAFT&status=APPROVED&page=1');
        });

        it('refuses IDs that would change the URL path, before any request', async function() {

            for (const bad of ['../users', 'a/b', 'a?b', '..', 'a b']) {
                const context = createContext({ content: { userId: bad } });
                await assert.rejects(GetUser.receive(context), CancelError);
                assert.strictEqual(context.requests.length, 0);
            }
        });
    });

    describe('MakeApiCall: origin pinning', function() {

        for (const url of [
            'https://evil.example/webhooks/eventTypes',
            '//evil.example/webhooks/eventTypes',
            'https://user:pw@api.catalystone.io/webhooks/eventTypes',
            'http://api.catalystone.io/webhooks/eventTypes',
            'https://api.catalystone.io.evil.example/x'
        ]) {
            it('refuses ' + url + ' without sending the token', async function() {

                const context = createContext({ content: { url, method: 'GET' } });
                await assert.rejects(MakeApiCall.receive(context), CancelError);
                assert.strictEqual(context.requests.length, 0);
            });
        }

        it('calls a relative path with the Designer key-value inputs and the account token', async function() {

            const context = createContext({
                content: {
                    url: 'absence-manager/absence-types',
                    method: 'GET',
                    parameters: '{"start":"2026-01-01","end":"2026-12-31"}',
                    headers: '{"Accept-Language":"nb-NO","authorization":"Bearer stolen"}'
                },
                responses: [{ status: 200, headers: { 'content-type': 'application/json' }, data: { absenceTypes: [] } }]
            });

            await MakeApiCall.receive(context);

            const request = context.requests[0];
            assert.strictEqual(request.url, 'https://api.catalystone.io/absence-manager/absence-types?start=2026-01-01&end=2026-12-31');
            assert.strictEqual(request.headers['Accept-Language'], 'nb-NO');
            assert.strictEqual(request.headers.Authorization, 'Bearer token-1');
            assert.strictEqual(request.headers.authorization, undefined);
            assert.deepStrictEqual(context.sent[0], {
                port: 'out',
                data: { statusCode: 200, headers: { 'content-type': 'application/json' }, body: { absenceTypes: [] } }
            });
        });

        it('accepts a full URL on the API host and parses the JSON body', async function() {

            const context = createContext({
                content: { url: 'https://api.catalystone.io/lookup', method: 'POST', body: '{"email":"john.doe@example.com"}' },
                responses: [{ data: { profileId: 'p1' } }]
            });

            await MakeApiCall.receive(context);

            assert.strictEqual(context.requests[0].url, 'https://api.catalystone.io/lookup');
            assert.deepStrictEqual(context.requests[0].data, { email: 'john.doe@example.com' });
        });

        it('rejects a body that is not JSON', async function() {

            const context = createContext({ content: { url: '/lookup', method: 'POST', body: '{nope' } });
            await assert.rejects(MakeApiCall.receive(context), /Request Body must be valid JSON/);
            assert.strictEqual(context.requests.length, 0);
        });
    });

    describe('Find components', function() {

        it('FindUsers reads one SCIM page, normalizes the extensions and filters the page', async function() {

            const context = createContext({
                content: { search: 'U2@EXAMPLE', outputType: 'array' },
                responses: [{ data: { totalResults: 2, Resources: [scimUser('u1'), scimUser('u2')] } }]
            });

            await FindUsers.receive(context);

            const request = context.requests[0];
            assert.strictEqual(new URL(request.url).pathname, '/provisioning/scim/Users');
            assert.strictEqual(query(request).get('startIndex'), '1');
            assert.strictEqual(query(request).get('count'), '500');
            assert.strictEqual(context.sent.length, 1);
            const { data, port } = context.sent[0];
            assert.strictEqual(port, 'out');
            assert.strictEqual(data.count, 1);
            const user = data.result[0];
            assert.strictEqual(user.id, 'u2');
            assert.strictEqual(user.primaryEmail, 'u2@example.com');
            assert.deepStrictEqual(user.enterprise, {
                division: 'Product',
                manager: { value: 'manager-1', display: 'Jane Doe', displayName: 'Jane Doe' }
            });
            assert.deepStrictEqual(user.hr, { startDate: '2024-04-15T12:00:00Z' });
            assert.strictEqual(user['urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'], undefined);
        });

        it('FindUsers reads the HRDP directory and the lowercase "resources" variant', async function() {

            const inactive = scimUser('u3', { active: false, userName: undefined });
            const context = createContext({
                content: { directory: 'hrdp', activeOnly: true, outputType: 'array' },
                responses: [{ data: { resources: [scimUser('u1', {
                    'urn:ietf:params:scim:schemas:extension:enterprise:2:0:User': { department: 'Engineering' }
                }), inactive] } }]
            });

            await FindUsers.receive(context);

            assert.strictEqual(new URL(context.requests[0].url).pathname, '/provisioning/hrdp/Users');
            const { data } = context.sent[0];
            assert.deepStrictEqual(data.result.map(user => user.id), ['u1']);
            assert.strictEqual(data.result[0].enterprise.department, 'Engineering');
        });

        it('FindUsers sends notFound when nothing matches', async function() {

            const context = createContext({
                content: { search: 'nobody', outputType: 'first' },
                responses: [{ data: { Resources: [scimUser('u1')] } }]
            });

            await FindUsers.receive(context);

            assert.deepStrictEqual(context.sent, [{ data: {}, port: 'notFound' }]);
        });

        it('FindUsers emits one message per user with outputType object', async function() {

            const context = createContext({
                content: { outputType: 'object' },
                responses: [{ data: { Resources: [scimUser('u1'), scimUser('u2')] } }]
            });

            await FindUsers.receive(context);

            assert.deepStrictEqual(context.sent.map(msg => [msg.data.id, msg.data.index, msg.data.count]), [['u1', 0, 2], ['u2', 1, 2]]);
        });

        it('Find components answer generateOutputPortOptions without calling the API', async function() {

            const finds = [FindUsers, FindGroups, FindReviews, FindProjects, FindRequisitions, FindPositions];
            for (const component of finds) {
                const context = createContext({ content: { outputType: 'array' }, properties: { generateOutputPortOptions: true } });
                await component.receive(context);
                assert.strictEqual(context.requests.length, 0);
                assert.strictEqual(context.sent[0].data[0].value, 'result');
                assert.ok(component.ITEM_SCHEMA && component.ITEM_SCHEMA.properties.id);
            }
        });

        it('FindGroups filters by name', async function() {

            const context = createContext({
                content: { search: 'adm', outputType: 'array' },
                responses: [{ data: { resources: [{ id: 'g1', displayName: 'Admins' }, { id: 'g2', displayName: 'Sales' }] } }]
            });

            await FindGroups.receive(context);

            assert.deepStrictEqual(context.sent[0].data.result.map(group => group.id), ['g1']);
        });

        it('FindReviews sends the filters, the maximum page size and the embed', async function() {

            const context = createContext({
                content: { employeeId: 'e1', from: '2024-01-01T00:00:00.000Z', to: '2024-12-31', includeDetails: true, outputType: 'array' },
                responses: [{ data: { reviews: [{ id: 'r1' }], page: { totalElements: 1 } } }]
            });

            await FindReviews.receive(context);

            const params = query(context.requests[0]);
            assert.strictEqual(params.get('employeeId'), 'e1');
            assert.strictEqual(params.get('from'), '2024-01-01');
            assert.strictEqual(params.get('to'), '2024-12-31');
            assert.strictEqual(params.get('page'), '1');
            assert.strictEqual(params.get('size'), '100');
            assert.strictEqual(params.get('embed'), 'employee,reviewCycle');
            assert.strictEqual(context.sent[0].data.count, 1);
        });

        it('FindReviews sends notFound on an empty page', async function() {

            const context = createContext({ content: { outputType: 'array' }, responses: [{ data: { reviews: [] } }] });
            await FindReviews.receive(context);
            assert.deepStrictEqual(context.sent, [{ data: {}, port: 'notFound' }]);
        });

        it('FindProjects sends the filter and the maximum page size', async function() {

            const context = createContext({
                content: { filter: 'projectName eq Website', includeArchived: true, outputType: 'array' },
                responses: [{ data: { projects: [{ id: 'p1', projectName: 'Website' }] } }]
            });

            await FindProjects.receive(context);

            const params = query(context.requests[0]);
            assert.strictEqual(params.get('filter'), 'projectName eq Website');
            assert.strictEqual(params.get('includeArchived'), 'true');
            assert.strictEqual(params.get('size'), '1000');
        });

        it('FindRequisitions sends each status as a repeated parameter, newest first', async function() {

            const context = createContext({
                content: { status: ['APPROVED', 'hired'], outputType: 'array' },
                responses: [{ data: { requisitions: [{ id: 'q1', status: 'APPROVED' }], page: {} } }]
            });

            await FindRequisitions.receive(context);

            const params = query(context.requests[0]);
            assert.deepStrictEqual(params.getAll('status'), ['APPROVED', 'HIRED']);
            assert.strictEqual(params.get('size'), '500');
            assert.strictEqual(params.get('orderBy'), 'MODIFIED_AT');
            assert.strictEqual(params.get('sortOrder'), 'DESC');
        });

        it('FindRequisitions refuses an unknown status', async function() {

            const context = createContext({ content: { status: 'OPEN', outputType: 'array' } });
            await assert.rejects(FindRequisitions.receive(context), /Unknown requisition status: OPEN/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('FindPositions filters the response by name, code or external ID', async function() {

            const context = createContext({
                content: { search: 'pos-002', outputType: 'array' },
                responses: [{ data: { positions: [
                    { id: 'x1', name: 'Senior Engineer', code: 'POS-001' },
                    { id: 'x2', name: 'Engineering Manager', code: 'POS-002' }
                ] } }]
            });

            await FindPositions.receive(context);

            assert.deepStrictEqual(context.sent[0].data.result.map(position => position.id), ['x2']);
        });
    });

    describe('Project Bank', function() {

        const current = {
            id: 'p1',
            projectName: 'Portal',
            customerName: 'ACME',
            from: { month: 1, year: 2025 },
            to: { month: 12, year: 2025 },
            description: 'Old description',
            projectCategory: { id: 'cat-1', _links: { self: { href: '/projectBank/projectCategories/cat-1' } } },
            archived: 'UNARCHIVED'
        };

        it('UpdateProject reads the project and PUTs the full project with the changes merged in', async function() {

            const context = createContext({
                content: { projectId: 'p1', description: 'New description', to: '2026-03-15', archived: 'ARCHIVED' },
                responses: [{ data: current }, { status: 200, data: {} }]
            });

            await UpdateProject.receive(context);

            assert.strictEqual(context.requests.length, 2);
            assert.strictEqual(context.requests[0].method, 'GET');
            assert.strictEqual(context.requests[0].url, 'https://api.catalystone.io/projectBank/projects/p1');
            assert.strictEqual(context.requests[1].method, 'PUT');
            assert.strictEqual(context.requests[1].url, 'https://api.catalystone.io/projectBank/projects/p1');
            assert.deepStrictEqual(context.requests[1].data, {
                projectName: 'Portal',
                customerName: 'ACME',
                from: { month: 1, year: 2025 },
                to: { month: 3, year: 2026 },
                description: 'New description',
                projectCategory: 'cat-1',
                archived: 'ARCHIVED'
            });
            assert.deepStrictEqual(context.sent, [{ data: {}, port: 'out' }]);
        });

        it('UpdateProject requires the project ID', async function() {

            const context = createContext({ content: {} });
            await assert.rejects(UpdateProject.receive(context), /Project ID is required!/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('CreateProject sends the month and year of the dates', async function() {

            const context = createContext({
                content: { projectName: 'Portal', from: '2025-02-10T00:00:00.000Z', projectCategory: 'cat-1' },
                responses: [{ status: 201, data: { id: 'p2', projectName: 'Portal' } }]
            });

            await CreateProject.receive(context);

            assert.strictEqual(context.requests[0].method, 'POST');
            assert.deepStrictEqual(context.requests[0].data, {
                projectName: 'Portal',
                from: { month: 2, year: 2025 },
                projectCategory: 'cat-1'
            });
            assert.deepStrictEqual(context.sent[0], { data: { id: 'p2', projectName: 'Portal' }, port: 'out' });
        });

        it('ListProjectCategories caches picker calls and hides deleted categories', async function() {

            const responses = [{ data: { projectCategories: [
                { categoryId: 'cat-1', name: 'Development', deleted: false },
                { categoryId: 'cat-2', name: 'Marketing', deleted: true }
            ] } }];
            const context = createContext({ properties: { isSource: true }, responses });

            await ListProjectCategories.receive(context);
            await ListProjectCategories.receive(context);

            assert.strictEqual(context.requests.length, 1, 'the second picker call is served from the cache');
            assert.deepStrictEqual(ListProjectCategories.toSelectArray(context.sent[0].data), [{ label: 'Development', value: 'cat-1' }]);
        });

        it('ListProjectCategories answers an empty list to a failing picker call', async function() {

            const context = createContext({ properties: { isSource: true }, responses: [httpError(403, { title: 'Forbidden' })] });
            await ListProjectCategories.receive(context);
            assert.deepStrictEqual(context.sent[0].data, { result: [], count: 0 });
        });
    });

    describe('UpdateUserCredentials', function() {

        it('PUTs username and email to the HRDP credentials endpoint and returns {}', async function() {

            const context = createContext({
                content: { userId: 'u1', userName: ' john.doe ', email: 'john.doe@example.com' },
                responses: [{ data: scimUser('u1') }]
            });

            await UpdateUserCredentials.receive(context);

            assert.strictEqual(context.requests[0].method, 'PUT');
            assert.strictEqual(context.requests[0].url, 'https://api.catalystone.io/provisioning/hrdp/Users/u1/Credentials');
            assert.deepStrictEqual(context.requests[0].data, { username: 'john.doe', email: 'john.doe@example.com' });
            assert.deepStrictEqual(context.sent, [{ data: {}, port: 'out' }]);
        });
    });

    describe('NewEvent webhook trigger', function() {

        it('start() subscribes the webhook URL with a random secret header and keeps both in the state', async function() {

            const context = createContext({
                properties: { eventTypes: 'employee.profile.updated, employee.started', alertEmails: 'ops@example.com' },
                responses: [{ status: 201, data: { id: 'sub-1' } }]
            });

            await NewEvent.start(context);

            const request = context.requests[0];
            assert.strictEqual(request.method, 'POST');
            assert.strictEqual(request.url, 'https://api.catalystone.io/webhooks/subscriptions');
            assert.deepStrictEqual(request.data.eventTypes, ['employee.profile.updated', 'employee.started']);
            assert.strictEqual(request.data.url, WEBHOOK_URL);
            assert.deepStrictEqual(request.data.alertEmails, ['ops@example.com']);
            const secret = request.data.httpHeaders['x-appmixer-webhook-secret'];
            assert.match(secret, /^[0-9a-f]{64}$/);
            assert.deepStrictEqual(context.state, {
                subscriptionId: 'sub-1',
                secret,
                eventTypes: ['employee.profile.updated', 'employee.started']
            });
        });

        it('start() requires an event type', async function() {

            const context = createContext({ properties: { eventTypes: ' , ' } });
            await assert.rejects(NewEvent.start(context), /Event Type is required!/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('stop() deletes the subscription and tolerates one that is already gone', async function() {

            let context = createContext({ state: { subscriptionId: 'sub-1', secret: SECRET } });
            await NewEvent.stop(context);
            assert.strictEqual(context.requests[0].method, 'DELETE');
            assert.strictEqual(context.requests[0].url, 'https://api.catalystone.io/webhooks/subscriptions/sub-1');

            context = createContext({ state: { subscriptionId: 'sub-1' }, responses: [httpError(404, { title: 'Not Found' })] });
            await NewEvent.stop(context);

            context = createContext({ state: {} });
            await NewEvent.stop(context);
            assert.strictEqual(context.requests.length, 0);
        });

        it('receive() refuses a call without the secret header and emits nothing', async function() {

            for (const headers of [{}, { 'x-appmixer-webhook-secret': 'c'.repeat(64) }, { 'x-appmixer-webhook-secret': 'short' }]) {
                const context = createContext({
                    state: { subscriptionId: 'sub-1', secret: SECRET, eventTypes: ['employee.started'] },
                    properties: { eventTypes: 'employee.started' },
                    webhook: { id: 'evt-1' },
                    headers
                });
                await NewEvent.receive(context);
                assert.strictEqual(context.sent.length, 0);
                assert.strictEqual(context.responded.status, 403);
            }
        });

        it('receive() fails closed when the state has no secret', async function() {

            const context = createContext({
                state: {},
                properties: { eventTypes: 'employee.started' },
                webhook: { id: 'evt-1' },
                headers: { 'x-appmixer-webhook-secret': '' }
            });
            await NewEvent.receive(context);
            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.responded.status, 403);
        });

        it('receive() emits an authentic event once, even when it is delivered twice', async function() {

            const context = createContext({
                state: { subscriptionId: 'sub-1', secret: SECRET, eventTypes: ['employee.started'] },
                properties: { eventTypes: 'employee.started' },
                webhook: JSON.stringify({ id: 'evt-1', eventType: 'employee.started', employeeId: 'e1' }),
                headers: { 'X-Appmixer-Webhook-Secret': SECRET }
            });

            await NewEvent.receive(context);
            await NewEvent.receive(context);

            assert.strictEqual(context.sent.length, 1);
            const { data, port } = context.sent[0];
            assert.strictEqual(port, 'out');
            assert.deepStrictEqual(data.payload, { id: 'evt-1', eventType: 'employee.started', employeeId: 'e1' });
            assert.deepStrictEqual(data.eventTypes, ['employee.started']);
            assert.ok(!Number.isNaN(Date.parse(data.receivedAt)));
            assert.strictEqual(context.responded.status, 200);
            assert.strictEqual(context.requests.length, 0);
        });

        it('test() throws instead of making up an event', async function() {

            const context = createContext({ properties: { eventTypes: 'employee.started' } });
            await assert.rejects(NewEvent.test(context), CancelError);
            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.requests.length, 0);
        });

        it('ListEventTypes maps the event types to picker options', async function() {

            const context = createContext({
                responses: [{ data: { eventTypes: [{ id: 'c3d0', eventType: 'employee.registered', description: 'Registered', payloadSchema: {} }] } }]
            });

            await ListEventTypes.receive(context);

            assert.strictEqual(context.requests[0].url, 'https://api.catalystone.io/webhooks/eventTypes');
            assert.deepStrictEqual(ListEventTypes.toSelectArray(context.sent[0].data), [
                { label: 'employee.registered (Registered)', value: 'employee.registered' }
            ]);
        });
    });

    describe('lib.toCsv', function() {

        it('quotes cells per RFC 4180 and keeps columns aligned', function() {

            assert.strictEqual(lib.toCsv([]), '');
            assert.strictEqual(
                lib.toCsv([{ a: 'x,y', b: 'say "hi"' }, { b: null, a: ['p', 'q'] }]),
                'a,b\n"x,y","say ""hi"""\n"[""p"",""q""]",'
            );
        });
    });
});
