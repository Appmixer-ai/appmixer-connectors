'use strict';

const assert = require('assert');
const path = require('path');
const sinon = require('sinon');
const { createMockContext } = require('../utils');

const CONNECTOR = path.join(__dirname, '../../src/appmixer/sympa');
const lib = require(path.join(CONNECTOR, 'lib.js'));
const component = name => require(path.join(CONNECTOR, 'core', name, `${name}.js`));

const API = 'https://api.sympahr.net/api';
const BASIC = `Basic ${Buffer.from('key-123:secret-456').toString('base64')}`;

const contextFor = (content = {}, response = { status: 200, headers: {}, data: { value: [] } }) => {
    const context = createMockContext();
    context.auth = { apiKey: 'key-123', apiSecret: 'secret-456' };
    context.messages = { in: { content } };
    context.httpRequest.resolves(response);
    return context;
};

const lastRequest = context => context.httpRequest.lastCall.args[0];
const sent = context => context.sendJson.lastCall.args;
const httpError = (status, data) => Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data, headers: {} }
});

const person = (id, fields = {}) => ({
    Employee_number: id,
    Given_first_names: `Person ${id}`,
    Surname: 'Test',
    created: '2024-05-03T10:21:03Z',
    modified: '2024-05-03T11:31:31Z',
    active: true,
    ...fields
});

describe('appmixer.sympa', function() {

    describe('OData helpers', () => {

        it('quotes strings and doubles single quotes', () => {
            assert.strictEqual(lib.odataString('Sweden'), '\'Sweden\'');
            assert.strictEqual(lib.odataString('O\'Brien'), '\'O\'\'Brien\'');
            assert.strictEqual(lib.odataString('\'; drop'), '\'\'\'; drop\'');
        });

        it('writes timestamps unquoted in UTC without milliseconds', () => {
            const context = contextFor();
            assert.strictEqual(lib.odataTimestamp(context, '2024-05-03T11:31:31.456Z', 'x'), '2024-05-03T11:31:31Z');
            assert.strictEqual(lib.odataTimestamp(context, '2024-05-03T13:31:31+02:00', 'x'), '2024-05-03T11:31:31Z');
            assert.strictEqual(lib.odataTimestamp(context, '', 'x'), undefined);
            assert.throws(() => lib.odataTimestamp(context, 'not a date', 'Modified Since'), context.CancelError);
        });

        it('keeps the calendar date of a date input', () => {
            const context = contextFor();
            assert.strictEqual(lib.odataDate(context, '2024-01-31', 'x'), '2024-01-31');
            assert.strictEqual(lib.odataDate(context, '2024-01-31T23:30:00.000Z', 'x'), '2024-01-31');
            assert.throws(() => lib.odataDate(context, 'tomorrow', 'At'), context.CancelError);
        });

        it('keeps only the digits of an employee number with a letter prefix', () => {
            const context = contextFor();
            assert.strictEqual(lib.employeeNumberFilterValue(context, 'EMP123'), '123');
            assert.strictEqual(lib.employeeNumberFilterValue(context, ' 46042 '), '46042');
            assert.throws(() => lib.employeeNumberFilterValue(context, '12-34'), context.CancelError);
            assert.throws(() => lib.employeeNumberFilterValue(context, '1\' or 1 eq 1'), context.CancelError);
        });

        it('combines filters with "and" and builds the query', () => {
            const context = contextFor();
            const query = lib.buildFindQuery(context, {
                clauses: ['active eq true', null],
                employeeNumber: 'EMP7',
                modifiedSince: '2024-01-01T10:00:00.000Z',
                filter: ' City eq \'Göteborg\' ',
                orderBy: 'Surname',
                top: 500
            });
            assert.deepStrictEqual(query, {
                $filter: '(active eq true) and (Employee_number eq \'7\') and (modified gt 2024-01-01T10:00:00Z) ' +
                    'and (City eq \'Göteborg\')',
                $orderby: 'Surname',
                $top: 500
            });
            assert.strictEqual(lib.buildFindQuery(context, { clauses: ['active eq true'] }).$filter, 'active eq true');
        });

        it('rejects At together with Since or Until', () => {
            const context = contextFor();
            assert.throws(() => lib.buildFindQuery(context, { at: '2024-01-01', since: '2023-01-01' }), context.CancelError);
            assert.deepStrictEqual(lib.buildFindQuery(context, { since: '2023-01-01', until: '2023-12-31' }),
                { since: '2023-01-01', until: '2023-12-31' });
        });

        it('percent-encodes values (spaces as %20) and keeps $ in option names', () => {
            assert.strictEqual(
                lib.toQueryString({ $filter: 'Name eq \'A&B\'', $top: 10, empty: '', none: undefined }),
                '?$filter=Name%20eq%20\'A%26B\'&$top=10'
            );
            assert.strictEqual(lib.toQueryString({}), '');
        });

        it('accepts only identifier interface names', () => {
            const context = contextFor();
            assert.strictEqual(lib.requireInterface(context, ' GenericPerson '), 'GenericPerson');
            assert.strictEqual(lib.requireInterface(context, 'AbsencesFI'), 'AbsencesFI');
            ['Generic/Person', '../x', 'GenericPerson?$top=1', 'Generic Person', '1Person'].forEach(value => {
                assert.throws(() => lib.requireInterface(context, value), context.CancelError, value);
            });
            assert.throws(() => lib.requireInterface(context, ''), /Interface is required/);
        });

        it('parses the key of a Location header', () => {
            assert.strictEqual(lib.parseLocationKey('GenericNewHire(50378539)'), '50378539');
            assert.strictEqual(
                lib.parseLocationKey('GenericFiles(35830)/Documents(ecfd38b3-c1f9-4a84-b35f-621a7fccdcf5)'),
                'ecfd38b3-c1f9-4a84-b35f-621a7fccdcf5'
            );
            assert.strictEqual(lib.parseLocationKey('https://api.sympahr.net/api/GenericNewHire(\'A-1\')'), 'A-1');
            assert.strictEqual(lib.parseLocationKey('GenericNewHire(\'O\'\'B\')'), 'O\'B');
            assert.strictEqual(lib.parseLocationKey(''), null);
            assert.strictEqual(lib.parseLocationKey(undefined), null);
            assert.strictEqual(lib.parseLocationKey('GenericNewHire'), null);
        });

        it('masks the API key for the account name', () => {
            assert.strictEqual(lib.maskKey('abcdef1234567890'), 'abcd****7890');
            assert.strictEqual(lib.maskKey('short'), 'sh****');
        });
    });

    describe('errors', () => {

        it('429 is a retryable error that explains the hourly limit', async () => {
            const context = contextFor({ interfaceName: 'GenericPerson' });
            context.httpRequest.rejects(httpError(429, ''));
            await assert.rejects(component('FindPeople').receive(context), err => {
                assert.ok(!(err instanceof context.CancelError));
                assert.match(err.message, /100 requests per hour/);
                return true;
            });
        });

        it('501 is a CancelError naming the supported operators', async () => {
            const context = contextFor({ interfaceName: 'GenericPerson', filter: 'Surname in (\'A\')' });
            context.httpRequest.rejects(httpError(501, { error: { message: 'Not implemented' } }));
            await assert.rejects(component('FindPeople').receive(context), err => {
                assert.ok(err instanceof context.CancelError);
                assert.match(err.message, /startswith/);
                assert.match(err.message, /Not implemented/);
                return true;
            });
        });

        it('400 carries the Sympa message', async () => {
            const context = contextFor({ interfaceName: 'GenericPerson', employeeNumber: '1' });
            context.httpRequest.rejects(httpError(400, { message: 'Error with SQM query: MissingFilterField' }));
            await assert.rejects(component('GetPerson').receive(context), /MissingFilterField/);
        });
    });

    describe('FindPeople', () => {

        it('reads one page with the filters and Basic auth', async () => {
            const records = [person('35830'), person('46043')];
            const context = contextFor({
                interfaceName: 'GenericPerson',
                activeOnly: true,
                modifiedSince: '2024-01-01T00:00:00Z',
                outputType: 'array'
            }, { status: 200, headers: {}, data: { value: records } });

            await component('FindPeople').receive(context);

            const request = lastRequest(context);
            assert.strictEqual(request.method, 'GET');
            assert.strictEqual(request.url, `${API}/GenericPerson?$filter=` +
                encodeURIComponent('(active eq true) and (modified gt 2024-01-01T00:00:00Z)') +
                '&$orderby=Employee_number&$top=500');
            assert.strictEqual(request.headers.Authorization, BASIC);
            assert.deepStrictEqual(sent(context), [{ result: records, count: 2 }, 'out']);
        });

        it('sends notFound when nothing matches', async () => {
            const context = contextFor({ interfaceName: 'GenericPerson', outputType: 'array' });
            await component('FindPeople').receive(context);
            assert.deepStrictEqual(sent(context), [{}, 'notFound']);
        });

        it('cancels without an interface and makes no request', async () => {
            const context = contextFor({ outputType: 'array' });
            await assert.rejects(component('FindPeople').receive(context), context.CancelError);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });

        it('generates output options from ITEM_SCHEMA without a request', async () => {
            const context = contextFor({ outputType: 'object' });
            context.properties = { generateOutputPortOptions: true };
            await component('FindPeople').receive(context);
            const [options, port] = sent(context);
            assert.strictEqual(port, 'out');
            assert.ok(options.find(option => option.value === 'E-mail_address_work'));
            assert.ok(options.find(option => option.value === 'Employee_number'));
            assert.strictEqual(context.httpRequest.callCount, 0);
        });
    });

    describe('GetPerson', () => {

        it('filters by the employee number and outputs the person', async () => {
            const context = contextFor({ interfaceName: 'GenericPerson', employeeNumber: 'EMP46042' },
                { status: 200, headers: {}, data: { value: [person('46042')] } });
            await component('GetPerson').receive(context);
            assert.strictEqual(lastRequest(context).url,
                `${API}/GenericPerson?$filter=${encodeURIComponent('Employee_number eq \'46042\'')}&$top=1`);
            assert.deepStrictEqual(sent(context), [person('46042'), 'out']);
        });

        it('throws when the person does not exist', async () => {
            const context = contextFor({ interfaceName: 'GenericPerson', employeeNumber: '1' });
            await assert.rejects(component('GetPerson').receive(context), context.CancelError);
        });
    });

    describe('history Find components', () => {

        it('FindEmployments filters approved rows with $expand and passes at', async () => {
            const context = contextFor({
                interfaceName: 'GenericEmployment',
                approvedOnly: true,
                at: '2024-01-01',
                outputType: 'array'
            }, { status: 200, headers: {}, data: { value: [{ Employee_number: '1', Employment_changes: [] }] } });
            await component('FindEmployments').receive(context);
            assert.strictEqual(lastRequest(context).url, `${API}/GenericEmployment?$orderby=Employee_number&$top=200` +
                `&$expand=${encodeURIComponent('Employment_changes($filter=Approval eq 5)')}&at=2024-01-01`);
        });

        it('FindOrganisationAssignments expands the Organisation array', async () => {
            const context = contextFor({ interfaceName: 'GenericOrganisation', approvedOnly: true, outputType: 'array' });
            await component('FindOrganisationAssignments').receive(context);
            assert.ok(lastRequest(context).url.includes(`$expand=${encodeURIComponent('Organisation($filter=Approval eq 5)')}`));
            assert.deepStrictEqual(sent(context), [{}, 'notFound']);
        });

        it('FindAbsences passes since and until to a country interface', async () => {
            const context = contextFor({
                interfaceName: 'AbsencesFI',
                employeeNumber: '35830',
                since: '2024-01-01',
                until: '2024-03-31',
                outputType: 'array'
            });
            await component('FindAbsences').receive(context);
            assert.strictEqual(lastRequest(context).url, `${API}/AbsencesFI?$filter=` +
                `${encodeURIComponent('Employee_number eq \'35830\'')}&$orderby=Employee_number&$top=200` +
                '&since=2024-01-01&until=2024-03-31');
        });

        it('FindRecords reads any interface with raw OData options', async () => {
            const context = contextFor({
                interfaceName: 'GenericCompensation',
                filter: 'Test_user eq false',
                expand: 'Compensation($filter=Valid_until eq null)',
                outputType: 'first'
            }, { status: 200, headers: {}, data: { value: [{ Employee_number: '1' }, { Employee_number: '2' }] } });
            await component('FindRecords').receive(context);
            assert.strictEqual(lastRequest(context).url, `${API}/GenericCompensation?$filter=Test_user%20eq%20false` +
                `&$top=200&$expand=${encodeURIComponent('Compensation($filter=Valid_until eq null)')}`);
            assert.deepStrictEqual(sent(context), [{ Employee_number: '1', index: 0, count: 2 }, 'out']);
        });
    });

    describe('ListInterfaces', () => {

        const serviceDocument = {
            '@odata.context': `${API}/$metadata`,
            value: [
                { name: 'GenericPerson', kind: 'EntitySet', url: 'GenericPerson' },
                { name: 'AbsencesFI', kind: 'EntitySet', url: 'AbsencesFI' },
                { name: 'AbsencesUK', kind: 'EntitySet', url: 'AbsencesUK' },
                { name: 'GenericNewHire', kind: 'EntitySet', url: 'GenericNewHire' },
                { name: 'GenericNewHireAttachments', kind: 'EntitySet', url: 'GenericNewHireAttachments' },
                { name: 'SomeFunction', kind: 'FunctionImport', url: 'SomeFunction' }
            ]
        };

        it('lists the entity sets of the service document', async () => {
            const context = contextFor({}, { status: 200, headers: {}, data: serviceDocument });
            await component('ListInterfaces').receive(context);
            assert.strictEqual(lastRequest(context).url, API);
            const [{ result, count }] = sent(context);
            assert.strictEqual(count, 5);
            assert.deepStrictEqual(result.map(item => item.name),
                ['AbsencesFI', 'AbsencesUK', 'GenericNewHire', 'GenericNewHireAttachments', 'GenericPerson']);
        });

        it('caches picker calls per credential', async () => {
            const context = contextFor({}, { status: 200, headers: {}, data: serviceDocument });
            context.properties = { isSource: true };
            const cache = {};
            context.staticCache = {
                get: sinon.stub().callsFake(async key => cache[key]),
                set: sinon.stub().callsFake(async (key, value) => {
                    cache[key] = value;
                })
            };
            await component('ListInterfaces').receive(context);
            await component('ListInterfaces').receive(context);
            assert.strictEqual(context.staticCache.set.firstCall.args[2], 10 * 60 * 1000);
            assert.ok(!context.staticCache.set.firstCall.args[0].includes('secret-456'));
            assert.strictEqual(context.httpRequest.callCount, 1);
            assert.ok(context.lock.calledTwice);
        });

        it('answers an empty list to a failing picker call', async () => {
            const context = contextFor({});
            context.properties = { isSource: true };
            context.httpRequest.rejects(httpError(401, ''));
            await component('ListInterfaces').receive(context);
            assert.deepStrictEqual(sent(context), [{ result: [], count: 0 }, 'out']);
        });

        it('offers the interfaces of the kind first, all of them when none matches', () => {
            const msg = { result: lib.parseServiceDocument(serviceDocument) };
            const ListInterfaces = component('ListInterfaces');
            assert.deepStrictEqual(ListInterfaces.absencesInterfaces(msg).map(option => option.value), ['AbsencesFI', 'AbsencesUK']);
            assert.deepStrictEqual(ListInterfaces.newHireInterfaces(msg).map(option => option.value), ['GenericNewHire']);
            assert.strictEqual(ListInterfaces.employmentInterfaces(msg).length, 5);
            assert.deepStrictEqual(ListInterfaces.toSelectArray({}), []);
        });
    });

    describe('CreateNewHire', () => {

        it('posts the new hire with @odata.type first and outputs the key from Location', async () => {
            const context = contextFor({
                interfaceName: 'GenericNewHire',
                candidateId: '50378539',
                givenFirstNames: 'Peter Michael',
                surname: 'Johnson',
                countrySetting: 'FI',
                originalHireDate: '2024-05-04T00:00:00.000Z',
                active: true,
                additionalFields: '{"E-mail_address_private": "peter@example.com", "Surname": "ignored"}'
            }, { status: 204, headers: { location: 'GenericNewHire(50378539)' }, data: '' });

            await component('CreateNewHire').receive(context);

            const request = lastRequest(context);
            assert.strictEqual(request.method, 'POST');
            assert.strictEqual(request.url, `${API}/GenericNewHire`);
            assert.strictEqual(Object.keys(request.data)[0], '@odata.type');
            assert.deepStrictEqual(request.data, {
                '@odata.type': 'GenericNewHire',
                'E-mail_address_private': 'peter@example.com',
                Surname: 'Johnson',
                Candidate_ID_from_ATS: '50378539',
                Given_first_names: 'Peter Michael',
                Country_setting: 'FI',
                Original_hire_date: '2024-05-04',
                active: true
            });
            assert.deepStrictEqual(sent(context), [{ candidateId: '50378539', location: 'GenericNewHire(50378539)' }, 'out']);
        });

        it('cancels without the required fields', async () => {
            for (const content of [
                { interfaceName: 'GenericNewHire', givenFirstNames: 'A', surname: 'B' },
                { interfaceName: 'GenericNewHire', candidateId: '1', surname: 'B' },
                { interfaceName: 'GenericNewHire', candidateId: '1', givenFirstNames: 'A' },
                { interfaceName: 'GenericNewHire', candidateId: '1', givenFirstNames: 'A', surname: 'B', additionalFields: '[1]' }
            ]) {
                const context = contextFor(content);
                await assert.rejects(component('CreateNewHire').receive(context), context.CancelError);
                assert.strictEqual(context.httpRequest.callCount, 0);
            }
        });
    });

    describe('UpdateNewHire', () => {

        it('patches only the given fields and outputs {}', async () => {
            const context = contextFor({
                interfaceName: 'GenericNewHire',
                candidateId: '50398539',
                phoneNumberPrivate: '+358 50 922 9392',
                active: ''
            }, { status: 204, headers: {}, data: '' });
            await component('UpdateNewHire').receive(context);
            const request = lastRequest(context);
            assert.strictEqual(request.method, 'PATCH');
            assert.strictEqual(request.url, `${API}/GenericNewHire(50398539)`);
            assert.deepStrictEqual(request.data, { '@odata.type': 'GenericNewHire', Phone_number_private: '+358 50 922 9392' });
            assert.deepStrictEqual(sent(context), [{}, 'out']);
        });

        it('sends active false from the select', async () => {
            const context = contextFor({ interfaceName: 'GenericNewHire', candidateId: '1', active: 'false' });
            await component('UpdateNewHire').receive(context);
            assert.strictEqual(lastRequest(context).data.active, false);
        });

        it('rejects a key that would change the path and an empty update', async () => {
            const bad = contextFor({ interfaceName: 'GenericNewHire', candidateId: '1)/x(', surname: 'B' });
            await assert.rejects(component('UpdateNewHire').receive(bad), bad.CancelError);
            const empty = contextFor({ interfaceName: 'GenericNewHire', candidateId: '1' });
            await assert.rejects(component('UpdateNewHire').receive(empty), /at least one field/);
            assert.strictEqual(bad.httpRequest.callCount + empty.httpRequest.callCount, 0);
        });
    });

    describe('UploadEmployeeDocument', () => {

        it('posts a multipart body with the json and Files parts', async () => {
            const context = contextFor({
                interfaceName: 'GenericFiles',
                employeeNumber: '35830',
                fileId: 'file-1',
                documentType: 'Employee CV from ATS',
                date: '2024-03-15'
            }, {
                status: 204,
                headers: { location: 'GenericFiles(35830)/Documents(ecfd38b3-c1f9-4a84-b35f-621a7fccdcf5)' },
                data: ''
            });
            context.getFileInfo = sinon.stub().resolves({ filename: 'cv.pdf', contentType: 'application/pdf', length: 7 });
            context.getFileReadStream = sinon.stub().resolves(require('stream').Readable.from([Buffer.from('%PDF-1.')]));

            await component('UploadEmployeeDocument').receive(context);

            const request = lastRequest(context);
            assert.strictEqual(request.method, 'POST');
            assert.strictEqual(request.url, `${API}/GenericFiles(35830)/Documents`);
            const boundary = /boundary=(.+)$/.exec(request.headers['Content-Type'])[1];
            const body = request.data.toString('utf8');
            assert.ok(body.startsWith(`--${boundary}\r\nContent-Disposition: form-data; name="json"\r\n\r\n` +
                '{"Date":"2024-03-15","Type_of_document":"Employee CV from ATS"}\r\n'));
            assert.ok(body.includes('Content-Disposition: form-data; name="Files"; filename="cv.pdf"\r\n' +
                'Content-Type: application/pdf\r\n\r\n%PDF-1.\r\n'));
            assert.ok(body.endsWith(`--${boundary}--\r\n`));
            assert.strictEqual(request.headers.Authorization, BASIC);
            assert.deepStrictEqual(sent(context), [{
                documentId: 'ecfd38b3-c1f9-4a84-b35f-621a7fccdcf5',
                employeeNumber: '35830',
                location: 'GenericFiles(35830)/Documents(ecfd38b3-c1f9-4a84-b35f-621a7fccdcf5)'
            }, 'out']);
        });

        it('cancels when the file does not exist', async () => {
            const context = contextFor({ interfaceName: 'GenericFiles', employeeNumber: '1', fileId: 'x', documentType: 'CV' });
            context.getFileInfo = sinon.stub().rejects(new Error('not found'));
            await assert.rejects(component('UploadEmployeeDocument').receive(context), context.CancelError);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });

        it('encodes a non-ASCII file name', () => {
            const { body } = lib.buildMultipart([{ name: 'Files', value: 'x', filename: 'Žádost "1".pdf' }]);
            const text = body.toString('utf8');
            assert.ok(text.includes('filename="__dost _1_.pdf"'));
            assert.ok(text.includes('filename*=UTF-8\'\'%C5%BD%C3%A1dost%20%221%22.pdf'));
        });
    });

    describe('MakeApiCall', () => {

        it('resolves paths relative to /api', () => {
            const context = contextFor();
            assert.strictEqual(lib.resolveApiUrl(context, 'GenericPerson'), `${API}/GenericPerson`);
            assert.strictEqual(lib.resolveApiUrl(context, '/GenericPerson'), `${API}/GenericPerson`);
            assert.strictEqual(lib.resolveApiUrl(context, '/api/GenericPerson'), `${API}/GenericPerson`);
            assert.strictEqual(lib.resolveApiUrl(context, '/$metadata'), `${API}/$metadata`);
            assert.strictEqual(lib.resolveApiUrl(context, '/api'), API);
            assert.strictEqual(lib.resolveApiUrl(context, `${API}/GenericPerson`), `${API}/GenericPerson`);
        });

        it('pins the origin to https://api.sympahr.net', () => {
            const context = contextFor();
            [
                'https://evil.example/api/GenericPerson',
                '//evil.example/api',
                'http://api.sympahr.net/api',
                'https://api.sympahr.net.evil.example/api',
                'https://user:pass@api.sympahr.net/api'
            ].forEach(url => assert.throws(() => lib.resolveApiUrl(context, url), context.CancelError, url));
        });

        it('sends the credential only to the pinned URL, with the query parameters', async () => {
            const context = contextFor({
                url: '/GenericPerson',
                method: 'GET',
                parameters: '{"$filter":"active eq true","$top":"5"}',
                headers: '{"Accept":"application/json","authorization":"Bearer stolen"}'
            }, { status: 200, headers: { 'content-type': 'application/json' }, data: { value: [] } });
            await component('MakeApiCall').receive(context);
            const request = lastRequest(context);
            assert.strictEqual(request.url, `${API}/GenericPerson?$filter=active%20eq%20true&$top=5`);
            assert.strictEqual(request.headers.Authorization, BASIC);
            assert.strictEqual(request.headers.authorization, undefined);
            assert.strictEqual(request.headers.Accept, 'application/json');
            assert.deepStrictEqual(sent(context), [{
                statusCode: 200,
                headers: { 'content-type': 'application/json' },
                body: { value: [] }
            }, 'out']);
        });

        it('makes no request for a foreign host', async () => {
            const context = contextFor({ url: 'https://evil.example/x', method: 'GET' });
            await assert.rejects(component('MakeApiCall').receive(context), context.CancelError);
            assert.strictEqual(context.httpRequest.callCount, 0);
        });
    });

    describe('triggers', () => {

        const START = Date.parse('2026-01-10T10:00:00Z');
        const MINUTE = 60 * 1000;
        let clock;

        const triggerContext = (properties = {}) => {
            const context = contextFor();
            clock = sinon.useFakeTimers({ now: START, toFake: ['Date'] });
            context.properties = { interfaceName: 'GenericPerson', pollInterval: '15', ...properties };
            context.state = {};
            context.saveState = sinon.stub().callsFake(async state => {
                context.state = JSON.parse(JSON.stringify(state));
            });
            return context;
        };

        const respond = (context, records) => {
            context.httpRequest.resolves({ status: 200, headers: {}, data: { value: records } });
        };
        const emitted = context => context.sendJson.getCalls().map(call => call.args[0].Employee_number);
        const at = minutes => new Date(START + minutes * MINUTE).toISOString().replace('.000Z', 'Z');

        afterEach(() => {
            if (clock) {
                clock.restore();
                clock = null;
            }
        });

        describe('PersonUpdated', () => {

            it('fires each change after the flow start once, by employee number and modified', async () => {
                const PersonUpdated = component('PersonUpdated');
                const context = triggerContext();
                await PersonUpdated.start(context);
                assert.strictEqual(context.httpRequest.callCount, 0);

                clock.tick(MINUTE);
                respond(context, [
                    person('2', { modified: at(0.5) }),
                    person('1', { modified: at(-10) })
                ]);
                await PersonUpdated.tick(context);
                const request = lastRequest(context);
                assert.strictEqual(request.url, `${API}/GenericPerson?$filter=` +
                    `${encodeURIComponent('modified gt 2026-01-10T10:00:00Z')}&$orderby=${encodeURIComponent('modified desc')}&$top=500`);
                assert.deepStrictEqual(emitted(context), ['2']);

                // Not due yet: no request.
                clock.tick(5 * MINUTE);
                await PersonUpdated.tick(context);
                assert.strictEqual(context.httpRequest.callCount, 1);

                // Due: the same change does not fire again, a new change of the same person does.
                clock.tick(10 * MINUTE);
                respond(context, [
                    person('2', { modified: at(15) }),
                    person('2', { modified: at(0.5) })
                ]);
                await PersonUpdated.tick(context);
                assert.strictEqual(context.httpRequest.callCount, 2);
                assert.deepStrictEqual(emitted(context), ['2', '2']);
                assert.strictEqual(context.sendJson.lastCall.args[0].modified, at(15));
            });

            it('keeps the known changes through an empty answer', async () => {
                const PersonUpdated = component('PersonUpdated');
                const context = triggerContext();
                await PersonUpdated.start(context);
                clock.tick(MINUTE);
                respond(context, [person('3', { modified: at(0.5) })]);
                await PersonUpdated.tick(context);
                clock.tick(15 * MINUTE);
                respond(context, []);
                await PersonUpdated.tick(context);
                clock.tick(15 * MINUTE);
                respond(context, [person('3', { modified: at(0.5) })]);
                await PersonUpdated.tick(context);
                assert.deepStrictEqual(emitted(context), ['3']);
            });

            it('initializes when start() did not run, without firing', async () => {
                const context = triggerContext();
                await component('PersonUpdated').tick(context);
                assert.strictEqual(context.httpRequest.callCount, 0);
                assert.ok(context.state.since);
            });

            it('test() sends the most recently modified person and throws when there is none', async () => {
                const PersonUpdated = component('PersonUpdated');
                const context = triggerContext();
                respond(context, [person('9')]);
                await PersonUpdated.test(context);
                assert.ok(lastRequest(context).url.endsWith(`$orderby=${encodeURIComponent('modified desc')}&$top=1`));
                assert.deepStrictEqual(sent(context), [person('9'), 'out']);
                assert.ok(context.saveState.notCalled);

                respond(context, []);
                await assert.rejects(PersonUpdated.test(context), context.CancelError);
            });
        });

        describe('NewPerson', () => {

            it('fires people created after the flow start, and placeholder-created people missing from the baseline', async () => {
                const NewPerson = component('NewPerson');
                const context = triggerContext();
                respond(context, [person('1'), person('2')]);
                await NewPerson.start(context);
                assert.strictEqual(lastRequest(context).url, `${API}/GenericPerson?$orderby=Employee_number`);
                assert.deepStrictEqual(context.state.ids, ['1', '2']);

                clock.tick(MINUTE);
                respond(context, [
                    person('10', { created: at(0.5), modified: at(0.5) }),
                    // Empty "created": new because it was not in the baseline.
                    person('11', { created: '0001-01-01T00:00:00', modified: at(0.6) }),
                    // In the baseline: modified only.
                    person('1', { created: '0001-01-01T00:00:00', modified: at(0.7) }),
                    // Created before the flow start, missing from the baseline (reporting lag): not new.
                    person('12', { created: at(-5), modified: at(0.2) })
                ]);
                await NewPerson.tick(context);
                assert.strictEqual(lastRequest(context).url, `${API}/GenericPerson?$filter=` +
                    encodeURIComponent('(created gt 2026-01-10T10:00:00Z) or (modified gt 2026-01-10T10:00:00Z)') +
                    `&$orderby=${encodeURIComponent('created desc')}&$top=500`);
                assert.deepStrictEqual(emitted(context), ['10', '11']);

                // The same people do not fire again.
                clock.tick(15 * MINUTE);
                respond(context, [
                    person('13', { created: at(14), modified: at(14) }),
                    person('10', { created: at(0.5), modified: at(10) }),
                    person('11', { created: '0001-01-01T00:00:00', modified: at(12) })
                ]);
                await NewPerson.tick(context);
                assert.deepStrictEqual(emitted(context), ['10', '11', '13']);
            });

            it('takes the baseline on the next tick when it failed at start, without firing', async () => {
                const NewPerson = component('NewPerson');
                const context = triggerContext();
                context.httpRequest.rejects(httpError(429, ''));
                await NewPerson.start(context);
                assert.ok(context.state.since);
                assert.strictEqual(context.state.ids, undefined);

                clock.tick(MINUTE);
                respond(context, [person('1', { created: '0001-01-01T00:00:00', modified: at(0.5) })]);
                await NewPerson.tick(context);
                assert.deepStrictEqual(context.state.ids, ['1']);
                assert.ok(context.sendJson.notCalled);

                clock.tick(15 * MINUTE);
                respond(context, [person('1', { created: '0001-01-01T00:00:00', modified: at(15) })]);
                await NewPerson.tick(context);
                assert.strictEqual(context.httpRequest.callCount, 3);
                assert.ok(context.sendJson.notCalled);
            });

            it('test() sends the most recently created person', async () => {
                const context = triggerContext();
                respond(context, [person('5')]);
                await component('NewPerson').test(context);
                assert.ok(lastRequest(context).url.endsWith(`$orderby=${encodeURIComponent('created desc')}&$top=1`));
                assert.deepStrictEqual(sent(context), [person('5'), 'out']);
                assert.ok(context.saveState.notCalled);
            });
        });
    });

    describe('auth', () => {

        const auth = require(path.join(CONNECTOR, 'auth.js'));

        it('validates against the service document with Basic auth', async () => {
            const context = createMockContext();
            Object.assign(context, { apiKey: 'key-123', apiSecret: 'secret-456' });
            context.httpRequest.resolves({ status: 200, data: { value: [] } });
            assert.strictEqual(await auth.definition.validate(context), true);
            assert.strictEqual(lastRequest(context).url, API);
            assert.strictEqual(lastRequest(context).headers.Authorization, BASIC);
        });

        it('explains rejected credentials and names the account by the masked key', async () => {
            const context = createMockContext();
            Object.assign(context, { apiKey: 'abcdef1234567890', apiSecret: 'x' });
            context.httpRequest.rejects(httpError(401, ''));
            await assert.rejects(auth.definition.validate(context), /rejected the API key and secret/);
            assert.deepStrictEqual(await auth.definition.requestProfileInfo(context), { name: 'Sympa (abcd****7890)' });
        });
    });
});
