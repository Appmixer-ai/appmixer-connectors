'use strict';

const assert = require('assert');
const crypto = require('crypto');
const path = require('path');

const connectorDir = path.join(__dirname, '../../src/appmixer/successfactors');
const lib = require(path.join(connectorDir, 'lib.js'));
const auth = require(path.join(connectorDir, 'auth.js'));
const core = (name) => require(path.join(connectorDir, 'core', name, `${name}.js`));

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PRIVATE_KEY = privateKey.export({ type: 'pkcs1', format: 'pem' });

const API_SERVER = 'https://api4.successfactors.com';

class CancelError extends Error {}

// A route answer carrying this key is a full response (status, headers, data), not just the body.
const RAW_RESPONSE = Symbol('rawResponse');

const httpError = (status, data = {}, headers = {}) => {

    const err = new Error(`Request failed with status code ${status}`);
    err.response = { status, data, headers };
    err.config = { data: 'SECRET-REQUEST-BODY' };
    return err;
};

/**
 * Component context. `routes` is a function (options, index) -> response data, or throws.
 */
function mockContext({ content = {}, properties = {}, state = {}, routes, authFields = {} } = {}) {

    const cache = {};
    const context = {
        auth: {
            apiServer: API_SERVER,
            companyId: 'ACMECORP',
            apiKey: 'API-KEY-1',
            userId: 'sfadmin',
            privateKey: PRIVATE_KEY,
            token: 'ENGINE-TOKEN',
            ...authFields
        },
        config: {},
        properties,
        state,
        componentId: 'component-1',
        flowDescriptor: { 'component-1': { label: 'SF' } },
        messages: { in: { content } },
        CancelError,
        requests: [],
        sent: [],
        savedStates: [],
        async httpRequest(options) {
            context.requests.push(options);
            const result = routes ? routes(options, context.requests.length - 1) : {};
            if (result && result[RAW_RESPONSE]) {
                return { status: result[RAW_RESPONSE], headers: result.headers || {}, data: result.data };
            }
            return { status: 200, headers: {}, data: result };
        },
        async sendJson(data, port) {
            context.sent.push({ data, port });
        },
        async saveState(newState) {
            context.savedStates.push(newState);
            context.state = newState;
        },
        async log() {},
        async lock() {
            return { unlock: async () => {} };
        },
        staticCache: {
            async get(key) { return cache[key]; },
            async set(key, value) { cache[key] = value; }
        }
    };
    return context;
}

const decodeUrl = (url) => decodeURIComponent(url);

describe('successfactors API server allow-list', function() {

    it('accepts the API servers of SAP data centers and keeps only the origin', function() {

        assert.strictEqual(lib.apiOrigin('https://api17.sapsf.com'), 'https://api17.sapsf.com');
        assert.strictEqual(lib.apiOrigin('api17.sapsf.com'), 'https://api17.sapsf.com');
        assert.strictEqual(lib.apiOrigin('https://API2.SuccessFactors.eu/odata/v2'), 'https://api2.successfactors.eu');
        assert.strictEqual(lib.apiOrigin('https://api-eu10.hr.cloud.sap/'), 'https://api-eu10.hr.cloud.sap');
        assert.strictEqual(lib.apiOrigin('https://api15.sapsf.cn'), 'https://api15.sapsf.cn');
        assert.strictEqual(lib.apiOrigin(' https://apisalesdemo8.successfactors.com '), 'https://apisalesdemo8.successfactors.com');
    });

    it('rejects other hosts, http, ports, credentials and look-alike domains', function() {

        for (const value of [
            'https://evil.example',
            'http://api17.sapsf.com',
            'https://api17.sapsf.com:8443',
            'https://user:pass@api17.sapsf.com',
            'https://api17.sapsf.com.evil.example',
            'https://evilsapsf.com',
            'https://sapsf.com',
            'evil.example/x?.sapsf.com',
            'https://evil.example#.sapsf.com',
            'https://evil.example\\@api17.sapsf.com',
            '',
            undefined
        ]) {
            assert.throws(() => lib.apiOrigin(value), /Invalid API Server URL/, String(value));
        }
    });

    it('auth validate() makes no request when the API server is not allowed', async function() {

        const context = mockContext();
        const authContext = {
            apiServer: 'https://evil.example',
            companyId: 'ACMECORP',
            apiKey: 'API-KEY-1',
            userId: 'sfadmin',
            privateKey: PRIVATE_KEY,
            httpRequest: context.httpRequest
        };
        await assert.rejects(() => auth.definition.validate(authContext), /Invalid API Server URL/);
        assert.strictEqual(context.requests.length, 0);
    });
});

describe('successfactors token', function() {

    it('auth validate() signs an assertion, posts it to /oauth/token and checks the user', async function() {

        const requests = [];
        const authContext = {
            apiServer: 'api4.successfactors.com',
            companyId: 'ACMECORP',
            apiKey: 'API-KEY-1',
            userId: '103245',
            privateKey: PRIVATE_KEY.replace(/\n/g, ' '),
            async httpRequest(options) {
                requests.push(options);
                if (options.url.endsWith('/oauth/token')) {
                    return { data: { access_token: 'NEW-TOKEN', token_type: 'Bearer', expires_in: 86399 } };
                }
                return { data: { d: { userId: '103245', username: 'admin' } } };
            }
        };

        const result = await auth.definition.validate(authContext);
        assert.deepStrictEqual(result, { token: 'NEW-TOKEN', expires: 86399 });
        assert.strictEqual(auth.definition.accountNameFromProfileInfo(authContext), '103245@ACMECORP');

        const [tokenRequest, userRequest] = requests;
        assert.strictEqual(tokenRequest.method, 'POST');
        assert.strictEqual(tokenRequest.url, `${API_SERVER}/oauth/token`);
        assert.strictEqual(tokenRequest.headers['Content-Type'], 'application/x-www-form-urlencoded');
        assert.strictEqual(tokenRequest.headers.Authorization, undefined);
        const form = new URLSearchParams(tokenRequest.data);
        assert.strictEqual(form.get('company_id'), 'ACMECORP');
        assert.strictEqual(form.get('client_id'), 'API-KEY-1');
        assert.strictEqual(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:saml2-bearer');
        assert.strictEqual(form.get('new_token'), 'true');
        const assertion = Buffer.from(form.get('assertion'), 'base64').toString('utf8');
        assert.match(assertion, /Recipient="https:\/\/api4\.successfactors\.com\/oauth\/token"/);
        assert.match(assertion, />103245<\/saml2:NameID>/);
        assert.match(assertion, />API-KEY-1<\/saml2:AttributeValue>/);
        assert.ok(!assertion.includes('PRIVATE KEY'));

        // A numeric user ID is still a string key.
        assert.strictEqual(decodeUrl(userRequest.url),
            `${API_SERVER}/odata/v2/User('103245')?$format=json&$select=userId,username`);
        assert.strictEqual(userRequest.headers.Authorization, 'Bearer NEW-TOKEN');
        assert.strictEqual(userRequest.headers['successfactors-sourcetype'], 'Appmixer');
    });

    it('turns a rejected token request into a message without the assertion', async function() {

        const authContext = {
            apiServer: API_SERVER,
            companyId: 'ACMECORP',
            apiKey: 'API-KEY-1',
            userId: 'sfadmin',
            privateKey: PRIVATE_KEY,
            async httpRequest() {
                throw httpError(401, 'OAUTH2_ERROR_UNABLE_TO_VERIFY_SAML_ASSERTION: Unable to verify the signature');
            }
        };
        await assert.rejects(() => auth.definition.validate(authContext), (err) => {
            assert.match(err.message, /did not issue an access token \(HTTP 401\)/);
            assert.match(err.message, /does not match the X\.509 certificate/);
            assert.strictEqual(err.config, undefined);
            assert.strictEqual(err.response, undefined);
            assert.ok(!err.message.includes('SECRET-REQUEST-BODY'));
            return true;
        });
    });

    it('re-mints the token once after a 401 and reuses it for later calls', async function() {

        let dataCalls = 0;
        const context = mockContext({
            content: { userId: 'jdoe' },
            routes(options) {
                if (options.url.endsWith('/oauth/token')) {
                    return { access_token: 'FRESH-TOKEN', expires_in: 86399 };
                }
                dataCalls++;
                if (options.headers.Authorization === 'Bearer ENGINE-TOKEN') {
                    throw httpError(401, { error: { code: 'UNAUTHORIZED', message: { value: 'expired' } } });
                }
                return { d: { userId: 'jdoe', __metadata: { uri: `${API_SERVER}/odata/v2/User('jdoe')` } } };
            }
        });

        await core('GetUser').receive(context);
        assert.strictEqual(dataCalls, 2);
        assert.strictEqual(context.requests.filter(r => r.url.endsWith('/oauth/token')).length, 1);
        assert.strictEqual(context.sent[0].data.userId, 'jdoe');

        // The next call goes straight out with the re-minted token.
        context.sent = [];
        await core('GetUser').receive(context);
        assert.strictEqual(context.requests.filter(r => r.url.endsWith('/oauth/token')).length, 1);
        assert.strictEqual(context.requests[context.requests.length - 1].headers.Authorization, 'Bearer FRESH-TOKEN');
    });

    it('fails with a clear rate-limit message when Retry-After is long', async function() {

        const context = mockContext({
            content: { userId: 'jdoe' },
            routes() {
                throw httpError(429, { error: { code: 'RateLimitExceeded' } }, {
                    'retry-after': '60',
                    'ratelimit-policy': '"tenant";q=600;w=60;m=hard'
                });
            }
        });
        await assert.rejects(() => core('GetUser').receive(context), /rate limit reached.*600.*Retry after 60 seconds/s);
        assert.strictEqual(context.requests.length, 1);
    });
});

describe('successfactors origin pinning (Make API Call)', function() {

    it('resolves relative paths and same-origin URLs against the account API server', function() {

        const context = mockContext();
        assert.strictEqual(lib.resolveApiUrl(context, '/odata/v2/User'), `${API_SERVER}/odata/v2/User`);
        assert.strictEqual(lib.resolveApiUrl(context, 'rest/timemanagement/absence/v1/x'),
            `${API_SERVER}/rest/timemanagement/absence/v1/x`);
        assert.strictEqual(lib.resolveApiUrl(context, `${API_SERVER}/odatav4/x`), `${API_SERVER}/odatav4/x`);
    });

    it('refuses other origins, protocol-relative URLs and credentials before any request', async function() {

        for (const url of [
            'https://evil.example/odata/v2/User',
            '//evil.example/odata/v2/User',
            'http://api4.successfactors.com/odata/v2/User',
            'https://user:pw@api4.successfactors.com/odata/v2/User',
            'https://api4.successfactors.com.evil.example/x'
        ]) {
            const context = mockContext({ content: { url, method: 'GET' } });
            await assert.rejects(() => core('MakeApiCall').receive(context), CancelError, url);
            assert.strictEqual(context.requests.length, 0, url);
        }
    });

    it('refuses a stored account whose API server is not allowed', async function() {

        const context = mockContext({ content: { userId: 'x' }, authFields: { apiServer: 'https://evil.example' } });
        await assert.rejects(() => core('GetUser').receive(context), /Invalid API Server URL/);
        assert.strictEqual(context.requests.length, 0);
    });

    it('sends the bearer token, user headers and query parameters', async function() {

        const context = mockContext({
            content: {
                url: '/odata/v2/User',
                method: 'GET',
                headers: '{"X-Test":"1","Authorization":"Basic nope"}',
                parameters: '{"$top":"5"}'
            },
            routes: () => ({ [RAW_RESPONSE]: 200, data: { d: { results: [] } }, headers: { 'x-sf-paging': 'offset' } })
        });
        await core('MakeApiCall').receive(context);
        const [req] = context.requests;
        assert.strictEqual(req.url, `${API_SERVER}/odata/v2/User`);
        assert.strictEqual(req.headers.Authorization, 'Bearer ENGINE-TOKEN');
        assert.strictEqual(req.headers['X-Test'], '1');
        assert.deepStrictEqual(req.params, { $top: '5' });
        assert.deepStrictEqual(context.sent[0].data.body, { d: { results: [] } });
        assert.strictEqual(context.sent[0].data.statusCode, 200);
    });
});

describe('successfactors OData values', function() {

    it('converts /Date(ms)/ and /Date(ms+0000)/ to ISO strings', function() {

        assert.strictEqual(lib.parseODataDate('/Date(1398190210000)/'), '2014-04-22T18:10:10.000Z');
        assert.strictEqual(lib.parseODataDate('/Date(1398190210000+0000)/'), '2014-04-22T18:10:10.000Z');
        assert.strictEqual(lib.parseODataDate('/Date(-62135596800000)/'), '0001-01-01T00:00:00.000Z');
        assert.strictEqual(lib.parseODataDate('2014-04-22'), null);
        assert.strictEqual(lib.parseODataDate(42), null);
    });

    it('cleans records: no __metadata, no deferred navigations, arrays for expanded collections', function() {

        const record = lib.cleanRecord({
            __metadata: { uri: 'https://x/odata/v2/User(\'a\')', type: 'SFOData.User' },
            userId: 'a',
            hireDate: '/Date(1614556800000)/',
            lastModifiedDateTime: '/Date(1700000000000+0000)/',
            hr: { __deferred: { uri: 'https://x/odata/v2/User(\'a\')/hr' } },
            manager: { __metadata: { uri: 'x' }, userId: 'b' },
            emailNav: { results: [{ __metadata: {}, emailAddress: 'a@b.c', createdOn: '/Date(0)/' }] },
            empty: null
        });
        assert.deepStrictEqual(record, {
            userId: 'a',
            hireDate: '2021-03-01T00:00:00.000Z',
            lastModifiedDateTime: '2023-11-14T22:13:20.000Z',
            manager: { userId: 'b' },
            emailNav: [{ emailAddress: 'a@b.c', createdOn: '1970-01-01T00:00:00.000Z' }],
            empty: null
        });
    });

    it('builds key predicates', function() {

        const context = mockContext();
        const key = (value) => decodeURIComponent(lib.keyPredicate(context, value));
        assert.strictEqual(key('admin'), '\'admin\'');
        assert.strictEqual(key('O\'Brien'), 'O\'Brien');
        assert.strictEqual(key('\'1001\''), '\'1001\'');
        assert.strictEqual(key('1001'), '1001');
        assert.strictEqual(key('1001L'), '1001L');
        assert.strictEqual(key('(\'admin\')'), '\'admin\'');
        assert.strictEqual(key('userId=\'x\',startDate=datetime\'2020-01-01T00:00:00\''),
            'userId=\'x\',startDate=datetime\'2020-01-01T00:00:00\'');
        // Path characters are percent-encoded, never a path separator.
        assert.ok(!lib.keyPredicate(context, 'a/b?c#d').includes('/'));
        assert.throws(() => lib.keyPredicate(context, ''), CancelError);
    });

    it('builds filters, literals and query strings', function() {

        assert.strictEqual(lib.quote('O\'Brien'), '\'O\'\'Brien\'');
        assert.strictEqual(lib.andFilters('a eq 1'), 'a eq 1');
        assert.strictEqual(lib.andFilters('a eq 1', null, '', 'b eq 2 or c eq 3'), '(a eq 1) and (b eq 2 or c eq 3)');
        assert.strictEqual(lib.andFilters(null, undefined), undefined);
        const date = new Date('2026-11-16T08:30:00.123Z');
        assert.strictEqual(lib.dateTimeOffsetLiteral(date), 'datetimeoffset\'2026-11-16T08:30:00Z\'');
        assert.strictEqual(lib.dateTimeLiteral(date), 'datetime\'2026-11-16T08:30:00\'');
        assert.strictEqual(lib.cursorLiteral('/Date(1700000000000+0000)/'), 'datetimeoffset\'2023-11-14T22:13:20Z\'');
        assert.strictEqual(lib.cursorLiteral('/Date(1700000000000)/'), 'datetime\'2023-11-14T22:13:20\'');
        assert.strictEqual(lib.queryString({ $filter: 'name eq \'a b\'', $top: 10, skip: undefined }),
            '$format=json&$filter=name%20eq%20\'a%20b\'&$top=10');
    });

    it('validates entity names, field lists and effective-dating combinations', function() {

        const context = mockContext();
        assert.strictEqual(lib.entitySetName(context, ' EmpJob '), 'EmpJob');
        assert.throws(() => lib.entitySetName(context, 'User/../x'), CancelError);
        assert.strictEqual(lib.fieldList(context, 'userId, startDate desc,personalInfoNav/firstName', 'X'),
            'userId,startDate desc,personalInfoNav/firstName');
        assert.throws(() => lib.fieldList(context, 'userId;drop', 'X'), CancelError);
        assert.deepStrictEqual(lib.effectiveDating(context, { fromDate: '2020-01-01T00:00:00.000Z' }),
            { asOfDate: undefined, fromDate: '2020-01-01', toDate: undefined });
        assert.throws(() => lib.effectiveDating(context, { asOfDate: '2026-01-01', toDate: '2026-02-01' }),
            /cannot be combined/);
        assert.throws(() => lib.effectiveDating(context, { asOfDate: 'yesterday' }), /YYYY-MM-DD/);
    });

    it('parses entity properties from $metadata', function() {

        const xml = '<?xml version="1.0"?><edmx:Edmx><edmx:DataServices><Schema>' +
            '<EntityType Name="Other"><Property Name="x" Type="Edm.String"/></EntityType>' +
            '<EntityType Name="FODepartment"><Key><PropertyRef Name="externalCode"/></Key>' +
            '<Property Name="externalCode" Type="Edm.String" sap:label="Code"/>' +
            '<Property Name="startDate" Type="Edm.DateTime" sap:label="Start Date &amp; Time"></Property>' +
            '<Property Name="headCount" Type="Edm.Int64"/>' +
            '<NavigationProperty Name="parentNav" Relationship="x"/>' +
            '</EntityType></Schema></edmx:DataServices></edmx:Edmx>';
        assert.deepStrictEqual(lib.parseEntityProperties(xml, 'FODepartment'), [
            { name: 'externalCode', type: 'Edm.String', label: 'Code' },
            { name: 'startDate', type: 'Edm.DateTime', label: 'Start Date & Time' },
            { name: 'headCount', type: 'Edm.Int64', label: 'headCount' }
        ]);
    });
});

describe('successfactors components', function() {

    it('Find Users builds the filter, selects core fields and flattens the manager', async function() {

        const context = mockContext({
            content: {
                email: 'jane.o\'neil@acme.com',
                department: 'Sales',
                managerId: '100012',
                includeInactive: true,
                modifiedSince: '2026-11-01T00:00:00.000Z',
                filter: 'country eq \'CZ\' or country eq \'SK\'',
                additionalFields: 'country',
                outputType: 'array'
            },
            routes: () => ({
                d: {
                    results: [{
                        __metadata: { uri: 'x' },
                        userId: 'jdoe',
                        hireDate: '/Date(1614556800000)/',
                        manager: { __metadata: { uri: 'y' }, userId: '100012' }
                    }]
                }
            })
        });
        await core('FindUsers').receive(context);

        const url = decodeUrl(context.requests[0].url);
        assert.ok(url.startsWith(`${API_SERVER}/odata/v2/User?$format=json&$filter=`), url);
        assert.ok(url.includes('(email eq \'jane.o\'\'neil@acme.com\') and (department eq \'Sales\') and ' +
            '(manager/userId eq \'100012\') and (status in \'t\',\'f\',\'T\',\'F\',\'e\',\'d\') and ' +
            '(lastModifiedDateTime ge datetimeoffset\'2026-11-01T00:00:00Z\') and (country eq \'CZ\' or country eq \'SK\')'), url);
        assert.ok(url.includes('&$select=userId,username,status,firstName,lastName,email,department,division,' +
            'location,title,jobCode,hireDate,empId,timeZone,lastModifiedDateTime,country,manager/userId'), url);
        assert.ok(url.includes('&$expand=manager&$orderby=lastModifiedDateTime desc&$top=1000'), url);
        assert.deepStrictEqual(context.sent, [{
            port: 'out',
            data: {
                result: [{ userId: 'jdoe', hireDate: '2021-03-01T00:00:00.000Z', managerId: '100012' }],
                count: 1
            }
        }]);
    });

    it('Find components send to notFound on an empty page', async function() {

        const context = mockContext({ content: { lastName: 'Nobody', outputType: 'array' }, routes: () => ({ d: { results: [] } }) });
        await core('FindCandidates').receive(context);
        assert.strictEqual(context.sent[0].port, 'notFound');
    });

    it('Find Job Information passes effective dating and refuses asOfDate with a range', async function() {

        const context = mockContext({
            content: { userId: 'jdoe', fromDate: '2020-01-01', toDate: '9999-12-31', outputType: 'first' },
            routes: () => ({ d: { results: [{ userId: 'jdoe', startDate: '/Date(1577836800000)/', seqNumber: '1' }] } })
        });
        await core('FindJobInformation').receive(context);
        const url = decodeUrl(context.requests[0].url);
        assert.ok(url.includes('$filter=userId eq \'jdoe\''), url);
        assert.ok(url.includes('&fromDate=2020-01-01&toDate=9999-12-31'), url);
        assert.deepStrictEqual(context.sent[0].data,
            { userId: 'jdoe', startDate: '2020-01-01T00:00:00.000Z', seqNumber: '1', index: 0, count: 1 });

        const bad = mockContext({ content: { asOfDate: '2026-01-01', fromDate: '2020-01-01', outputType: 'array' } });
        await assert.rejects(() => core('FindJobInformation').receive(bad), CancelError);
        assert.strictEqual(bad.requests.length, 0);
    });

    it('Find Employees flattens PerPerson with its expanded navigations', async function() {

        const context = mockContext({
            content: { lastName: 'Doe', outputType: 'array' },
            routes: () => ({
                d: {
                    results: [{
                        personIdExternal: '103245',
                        lastModifiedDateTime: '/Date(1700000000000+0000)/',
                        personalInfoNav: { results: [{ firstName: 'Jane', lastName: 'Doe' }] },
                        emailNav: { results: [
                            { emailAddress: 'private@x.com', isPrimary: false },
                            { emailAddress: 'jane.doe@acme.com', isPrimary: true }
                        ] },
                        employmentNav: { results: [{
                            userId: '103245',
                            startDate: '/Date(1614556800000)/',
                            endDate: null,
                            jobInfoNav: { results: [{ jobTitle: 'AE', department: 'SALES_EU', managerId: '100012', emplStatus: '3602' }] }
                        }] }
                    }]
                }
            })
        });
        await core('FindEmployees').receive(context);
        const url = decodeUrl(context.requests[0].url);
        assert.ok(url.includes('$filter=personalInfoNav/lastName eq \'Doe\''), url);
        assert.ok(url.includes('$expand=personalInfoNav,emailNav,employmentNav,employmentNav/jobInfoNav'), url);
        assert.ok(url.includes('$top=200'), url);
        const [employee] = context.sent[0].data.result;
        assert.strictEqual(employee.personIdExternal, '103245');
        assert.strictEqual(employee.userId, '103245');
        assert.strictEqual(employee.firstName, 'Jane');
        assert.strictEqual(employee.email, 'jane.doe@acme.com');
        assert.strictEqual(employee.employmentStartDate, '2021-03-01T00:00:00.000Z');
        assert.strictEqual(employee.jobTitle, 'AE');
        assert.strictEqual(employee.managerId, '100012');
        assert.strictEqual(employee.lastModifiedDateTime, '2023-11-14T22:13:20.000Z');
    });

    it('Get Record reads Entity(key) and cleans the record', async function() {

        const context = mockContext({
            content: { entity: 'FODepartment', key: 'externalCode=\'SALES\',startDate=datetime\'2020-01-01T00:00:00\'' },
            routes: () => ({ d: { __metadata: { uri: 'x' }, externalCode: 'SALES', startDate: '/Date(1577836800000)/' } })
        });
        await core('GetRecord').receive(context);
        assert.strictEqual(decodeUrl(context.requests[0].url),
            `${API_SERVER}/odata/v2/FODepartment(externalCode='SALES',startDate=datetime'2020-01-01T00:00:00')?$format=json`);
        assert.deepStrictEqual(context.sent[0].data, { externalCode: 'SALES', startDate: '2020-01-01T00:00:00.000Z' });
    });

    it('Get Record output options come from the entity $metadata (cached)', async function() {

        const xml = '<EntityType Name="User"><Property Name="userId" Type="Edm.String" sap:label="User ID"/>' +
            '<Property Name="hireDate" Type="Edm.DateTime"/></EntityType>';
        const context = mockContext({
            content: { entity: 'User', key: '\'0\'' },
            properties: { generateOutputPortOptions: true },
            routes: () => xml
        });
        await core('GetRecord').receive(context);
        await core('GetRecord').receive(context);
        assert.strictEqual(context.requests.length, 1);
        assert.strictEqual(context.requests[0].url, `${API_SERVER}/odata/v2/User/$metadata`);
        assert.deepStrictEqual(context.sent[0].data, [
            { label: 'User ID (userId)', value: 'userId', schema: { type: 'string' } },
            { label: 'hireDate', value: 'hireDate', schema: { type: 'string', format: 'date-time' } }
        ]);
    });

    it('Upsert Record fails on a per-record ERROR hidden in HTTP 200', async function() {

        const context = mockContext({
            content: { entity: 'User', key: 'jdoe', record: '{"email":"bad"}' },
            routes: () => ({ d: [{ key: null, status: 'ERROR', editStatus: null, message: 'Invalid email', index: 0, httpCode: 400 }] })
        });
        await assert.rejects(() => core('UpsertRecord').receive(context), (err) => {
            assert.ok(err instanceof CancelError);
            assert.match(err.message, /rejected the record \(HTTP 400\): Invalid email/);
            return true;
        });
        assert.strictEqual(context.sent.length, 0);
    });

    it('Upsert Record posts __metadata.uri and returns the result entry', async function() {

        const context = mockContext({
            content: { entity: 'User', key: 'jdoe', record: { email: 'jane@acme.com', __metadata: { uri: 'ignored' } }, purgeType: 'full' },
            routes: () => ({ d: [{ key: 'User/userId=jdoe', status: 'OK', editStatus: 'UPDATED', message: null, index: 0, httpCode: 204 }] })
        });
        await core('UpsertRecord').receive(context);
        const [req] = context.requests;
        assert.strictEqual(req.method, 'POST');
        assert.strictEqual(req.url, `${API_SERVER}/odata/v2/upsert?$format=json&purgeType=full`);
        assert.deepStrictEqual(req.data, { __metadata: { uri: 'User(\'jdoe\')' }, email: 'jane@acme.com' });
        assert.deepStrictEqual(context.sent[0].data,
            { key: 'User/userId=jdoe', status: 'OK', editStatus: 'UPDATED', httpCode: 204, message: '', index: 0 });

        const server = mockContext({
            content: { entity: 'User', record: '{}' },
            routes: () => ({ d: [{ status: 'ERROR', message: 'Internal server error', httpCode: 500 }] })
        });
        await assert.rejects(() => core('UpsertRecord').receive(server), (err) => !(err instanceof CancelError));
        assert.deepStrictEqual(server.requests[0].data[lib.METADATA_KEY], { uri: 'User', type: 'SFOData.User' });
    });

    it('Delete Record deletes Entity(key) and returns {}', async function() {

        const context = mockContext({ content: { entity: 'EmployeeTime', key: 'abc123' }, routes: () => ({}) });
        await core('DeleteRecord').receive(context);
        assert.strictEqual(context.requests[0].method, 'DELETE');
        assert.strictEqual(decodeUrl(context.requests[0].url), `${API_SERVER}/odata/v2/EmployeeTime('abc123')?$format=json`);
        assert.deepStrictEqual(context.sent, [{ data: {}, port: 'out' }]);
    });

    it('List Entities returns the service document entity sets and an empty list in the inspector on error', async function() {

        const context = mockContext({ routes: () => ({ d: { EntitySets: ['User', 'EmpJob', 'Candidate'] } }) });
        await core('ListEntities').receive(context);
        assert.deepStrictEqual(context.sent[0].data, { result: ['Candidate', 'EmpJob', 'User'], count: 3 });
        assert.deepStrictEqual(core('ListEntities').toSelectArray(context.sent[0].data)[0], { label: 'Candidate', value: 'Candidate' });

        const failing = mockContext({ properties: { isSource: true }, routes: () => { throw httpError(500, 'down'); } });
        await core('ListEntities').receive(failing);
        assert.deepStrictEqual(failing.sent[0].data, { result: [], count: 0 });
    });
});

describe('successfactors polling triggers', function() {

    const userPage = (users) => ({ d: { results: users } });
    const user = (userId, ms) => ({
        __metadata: { uri: `${API_SERVER}/odata/v2/User('${userId}')` },
        userId,
        lastModifiedDateTime: `/Date(${ms}+0000)/`,
        manager: null
    });

    it('records a baseline on the first poll and emits nothing', async function() {

        const context = mockContext({ properties: {}, routes: () => userPage([user('a', 1700000000000)]) });
        await core('UserUpdated').tick(context);
        assert.strictEqual(context.sent.length, 0);
        const url = decodeUrl(context.requests[0].url);
        assert.ok(url.includes('$orderby=lastModifiedDateTime desc&$top=1'), url);
        assert.strictEqual(context.state.initialized, true);
        assert.strictEqual(context.state.cursor, '/Date(1700000000000+0000)/');
    });

    it('emits changes after the cursor, oldest first, with the timestamp on the left side', async function() {

        const context = mockContext({
            properties: { includeInactive: true },
            state: {
                initialized: true,
                cursor: '/Date(1700000000000+0000)/',
                known: { a: '/Date(1700000000000+0000)/' },
                lastPollAt: 1
            },
            routes: () => userPage([
                user('a', 1700000000000), // the boundary record seen already
                user('b', 1700000100000),
                user('a', 1700000200000) // changed again
            ])
        });
        await core('UserUpdated').tick(context);

        const url = decodeUrl(context.requests[0].url);
        assert.ok(url.includes('$filter=(status in \'t\',\'f\',\'T\',\'F\',\'e\',\'d\') and ' +
            '(lastModifiedDateTime ge datetimeoffset\'2023-11-14T22:13:20Z\')'), url);
        assert.ok(url.includes('$orderby=lastModifiedDateTime asc&$top=1000'), url);
        assert.deepStrictEqual(context.sent.map(item => [item.data.userId, item.data.lastModifiedDateTime]), [
            ['b', '2023-11-14T22:15:00.000Z'],
            ['a', '2023-11-14T22:16:40.000Z']
        ]);
        assert.strictEqual(context.state.cursor, '/Date(1700000200000+0000)/');

        // The same answer again fires nothing (key + timestamp dedupe).
        context.sent = [];
        context.state.lastPollAt = 1;
        await core('UserUpdated').tick(context);
        assert.strictEqual(context.sent.length, 0);
    });

    it('keeps the state on an empty answer and fires nothing afterwards', async function() {

        const state = { initialized: true, cursor: '/Date(1700000000000+0000)/', known: { a: '/Date(1700000000000+0000)/' }, lastPollAt: 1 };
        let answer = userPage([]);
        const context = mockContext({ properties: {}, state, routes: () => answer });
        await core('UserUpdated').tick(context);
        assert.strictEqual(context.sent.length, 0);
        assert.strictEqual(context.state.cursor, state.cursor);
        assert.deepStrictEqual(context.state.known, state.known);

        answer = userPage([user('a', 1700000000000)]);
        context.state.lastPollAt = 1;
        await core('UserUpdated').tick(context);
        assert.strictEqual(context.sent.length, 0);
    });

    it('does not re-fire a current slice that the audit log matched again (timestamp older than the cursor)', async function() {

        const record = {
            __metadata: { uri: `${API_SERVER}/odata/v2/EmpJob(seqNumber=1L,startDate=datetime'2017-11-14T00:00:00',userId='cgrant')` },
            userId: 'cgrant',
            lastModifiedDateTime: '/Date(1517894240000+0000)/'
        };
        const context = mockContext({
            properties: { entity: 'EmpJob' },
            state: { initialized: true, cursor: '/Date(1519862400000+0000)/', known: {}, lastPollAt: 1 },
            routes: () => ({ d: { results: [record] } })
        });
        await core('NewOrUpdatedRecord').tick(context);
        assert.strictEqual(context.sent.length, 1);
        context.state.lastPollAt = 1;
        await core('NewOrUpdatedRecord').tick(context);
        assert.strictEqual(context.sent.length, 1);
        // The cursor does not move back.
        assert.strictEqual(context.state.cursor, '/Date(1519862400000+0000)/');
    });

    it('uses a datetime literal for Edm.DateTime cursors and waits for the polling interval', async function() {

        const context = mockContext({
            properties: { entity: 'cust_Thing', timestampField: 'lastModifiedDateTime', pollingInterval: 30 },
            state: { initialized: true, cursor: '/Date(1700000000000)/', known: {}, lastPollAt: Date.now() - 10 * 60 * 1000 },
            routes: () => ({ d: { results: [] } })
        });
        await core('NewOrUpdatedRecord').tick(context);
        assert.strictEqual(context.requests.length, 0, 'not due yet');

        context.state.lastPollAt = Date.now() - 31 * 60 * 1000;
        await core('NewOrUpdatedRecord').tick(context);
        assert.ok(decodeUrl(context.requests[0].url).includes('lastModifiedDateTime ge datetime\'2023-11-14T22:13:20\''));
    });

    it('pages with $skip up to the cap when a page is full', async function() {

        const full = Array.from({ length: 1000 }, (item, index) => user(`u${index}`, 1700000000000 + index));
        let calls = 0;
        const context = mockContext({
            properties: {},
            state: { initialized: true, cursor: '/Date(1600000000000+0000)/', known: {}, lastPollAt: 1 },
            routes: () => {
                calls++;
                return userPage(calls < 3 ? full : []);
            }
        });
        await core('UserUpdated').tick(context);
        assert.strictEqual(context.requests.length, 3);
        assert.ok(decodeUrl(context.requests[1].url).includes('$skip=1000'));
        // Records repeated on the second page (same key + timestamp) fire once.
        assert.strictEqual(context.sent.length, 1000);
        assert.ok(Object.keys(context.state.known).length <= 500);
    });

    it('New Job Application emits only IDs above the highest one seen', async function() {

        const app = (applicationId) => ({ __metadata: { uri: 'x' }, applicationId: String(applicationId), jobReqId: '7' });
        const context = mockContext({ properties: { jobReqId: '7' }, routes: () => ({ d: { results: [app(100)] } }) });
        await core('NewJobApplication').tick(context);
        assert.strictEqual(context.sent.length, 0);
        assert.strictEqual(context.state.maxId, '100');

        context.state.lastPollAt = 1;
        const next = mockContext({
            properties: { jobReqId: '7' },
            state: context.state,
            routes: () => ({ d: { results: [app(100), app(101), app(102)] } })
        });
        await core('NewJobApplication').tick(next);
        const url = decodeUrl(next.requests[0].url);
        assert.ok(url.includes('$filter=(jobReqId eq 7) and (applicationId gt 100)'), url);
        assert.deepStrictEqual(next.sent.map(item => item.data.applicationId), ['101', '102']);
        assert.strictEqual(next.state.maxId, '102');
    });

    it('New Employee polls EmpEmployment by createdDateTime and flattens the user', async function() {

        const context = mockContext({
            properties: {},
            state: { initialized: true, cursor: '/Date(1700000000000+0000)/', known: {}, lastPollAt: 1 },
            routes: () => ({ d: { results: [{
                __metadata: { uri: `${API_SERVER}/odata/v2/EmpEmployment(personIdExternal='p1',userId='u1')` },
                personIdExternal: 'p1',
                userId: 'u1',
                createdDateTime: '/Date(1700000500000+0000)/',
                userNav: { __metadata: {}, firstName: 'Jane', lastName: 'Doe', email: 'j@x.com', username: 'jdoe' }
            }] } })
        });
        await core('NewEmployee').tick(context);
        const url = decodeUrl(context.requests[0].url);
        assert.ok(url.includes('$filter=createdDateTime ge datetimeoffset\'2023-11-14T22:13:20Z\''), url);
        assert.ok(url.includes('$expand=userNav'), url);
        assert.deepStrictEqual(context.sent[0].data, {
            personIdExternal: 'p1',
            userId: 'u1',
            createdDateTime: '2023-11-14T22:21:40.000Z',
            firstName: 'Jane',
            lastName: 'Doe',
            email: 'j@x.com',
            username: 'jdoe'
        });
    });

    it('test() emits the newest record without touching the state, and throws when there is none', async function() {

        const context = mockContext({ properties: {}, routes: () => userPage([user('a', 1700000000000)]) });
        await core('UserUpdated').test(context);
        assert.strictEqual(context.sent.length, 1);
        assert.strictEqual(context.sent[0].data.userId, 'a');
        assert.strictEqual(context.savedStates.length, 0);

        const empty = mockContext({ properties: {}, routes: () => userPage([]) });
        await assert.rejects(() => core('UserUpdated').test(empty), CancelError);
    });
});
