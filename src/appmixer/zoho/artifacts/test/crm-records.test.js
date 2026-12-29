const assert = require('assert');
const records = require('../../crm/records');
const CreateRecord = require('../../crm/CreateRecord/CreateRecord');
const UpdateRecord = require('../../crm/UpdateRecord/UpdateRecord');
const GetRecord = require('../../crm/GetRecord/GetRecord');
const FindRecords = require('../../crm/FindRecords/FindRecords');
const DeleteRecord = require('../../crm/DeleteRecord/DeleteRecord');
const GenerateRecordOutput = require('../../crm/GenerateRecordOutput/GenerateRecordOutput');
const ListModules = require('../../crm/ListModules/ListModules');
const UpdatedRecord = require('../../crm/UpdatedRecord/UpdatedRecord');
const DeletedRecord = require('../../crm/DeletedRecord/DeletedRecord');

class CancelError extends Error {}

const field = (name, dataType, jsonType, extra = {}) => ({
    'api_name': name,
    'display_label': name.replace(/_/g, ' '),
    'data_type': dataType,
    'json_type': jsonType,
    'operation_type': { 'api_create': true, 'api_update': true },
    ...extra
});

const FIELDS = [
    field('Name', 'text', 'string'),
    field('Contract_Value', 'currency', 'double'),
    field('Seats', 'integer', 'integer'),
    field('Auto_Renew', 'boolean', 'boolean'),
    field('Start_Date', 'date', 'string'),
    field('Kick_Off', 'datetime', 'string'),
    field('Account', 'lookup', 'jsonobject'),
    field('Regions', 'multiselectpicklist', 'jsonarray'),
    field('Tag', 'text', 'jsonarray'),
    field('Items', 'subform', 'jsonarray'),
    field('Created_Time', 'datetime', 'string', { 'operation_type': { 'api_create': false, 'api_update': false } })
];

const success = () => ({ data: [{ code: 'SUCCESS', status: 'success', details: { id: '1' } }] });

// Context of an EU account. `answer(request)` returns the response body of a record request.
function mockContext({ content = {}, properties = {}, webhook, state = {}, answer = success } = {}) {

    const requests = [];
    const sent = [];
    const responses = [];
    const cache = new Map();
    const httpRequest = {
        create: () => async request => {
            requests.push(request);
            if (request.url.endsWith('/settings/fields')) {
                return { data: { fields: FIELDS } };
            }
            return { data: answer(request) };
        }
    };
    const context = {
        auth: { accessToken: 'token' },
        profileInfo: { id: 'user-1', region: 'eu' },
        properties,
        config: {},
        CancelError,
        httpRequest,
        messages: webhook ? { webhook: { content: { data: webhook } } } : { in: { content } },
        sendJson: async (data, port) => sent.push({ data, port }),
        response: async (body, status = 200) => responses.push({ body, status }),
        loadState: async () => state,
        lock: async () => ({ unlock: async () => {} }),
        staticCache: { get: async key => cache.get(key), set: async (key, value) => cache.set(key, value) },
        log: async () => {}
    };
    const recordRequests = () => requests.filter(({ url }) => !url.includes('/settings/'));
    return { context, sent, responses, recordRequests };
}

const rows = object => ({ AND: Object.entries(object).map(([name, value]) => ({ name, value })) });

describe('Zoho CRM records of any module', () => {

    it('UpdateRecord: sends the values in the types Zoho expects', async () => {

        const { context, sent, recordRequests } = mockContext({
            content: {
                module: 'Contracts',
                recordId: '42',
                fields: rows({
                    Name: 123,
                    Contract_Value: '12.5',
                    Seats: '5',
                    Auto_Renew: 'true',
                    Start_Date: '2026-12-24T00:00:00.000Z',
                    Kick_Off: '2026-12-24T10:00:00.000Z',
                    Account: '777',
                    Regions: 'EMEA, APAC',
                    Tag: 'vip',
                    Items: '[{"Qty": 1}]'
                })
            }
        });
        await UpdateRecord.receive(context);
        const [request] = recordRequests();
        assert.strictEqual(request.method, 'PUT');
        assert.strictEqual(request.url, '/crm/v8/Contracts/42');
        assert.deepStrictEqual(request.data.data, [{
            Name: '123',
            Contract_Value: 12.5,
            Seats: 5,
            Auto_Renew: true,
            Start_Date: '2026-12-24',
            Kick_Off: '2026-12-24T10:00:00+00:00',
            Account: { id: '777' },
            Regions: ['EMEA', 'APAC'],
            Tag: [{ name: 'vip' }],
            Items: [{ Qty: 1 }]
        }]);
        assert.deepStrictEqual(sent, [{ data: {}, port: 'out' }]);
    });

    it('UpdateRecord: skips an empty value and clears a field on null', async () => {

        const { context, recordRequests } = mockContext({
            content: { module: 'Contracts', recordId: '42', fields: rows({ Name: '', Seats: 'null', Regions: 'EMEA' }) }
        });
        await UpdateRecord.receive(context);
        assert.deepStrictEqual(recordRequests()[0].data.data, [{ Seats: null, Regions: ['EMEA'] }]);
    });

    it('refuses what Zoho would drop silently or cannot store, before any write', async () => {

        for (const [fields, message] of [
            [{ Nonexistent: 'x' }, /has no field with the API name "Nonexistent"/],
            [{ Created_Time: '2026-12-24' }, /read-only/],
            [{ Seats: 'many' }, /must be a number/],
            [{ Auto_Renew: 'maybe' }, /must be true or false/],
            [{ Start_Date: 'tomorrow' }, /ISO 8601/],
            [{ Items: 'x' }, /valid JSON/],
            [{ Name: '' }, /Fields is required/]
        ]) {
            const { context, recordRequests } = mockContext({
                content: { module: 'Contracts', recordId: '42', fields: rows(fields) }
            });
            await assert.rejects(UpdateRecord.receive(context), err => {
                assert.ok(err instanceof CancelError);
                assert.match(err.message, message);
                return true;
            });
            assert.strictEqual(recordRequests().length, 0);
        }
    });

    it('refuses a module that is not an API name', async () => {

        for (const module of ['Sales Orders', '../settings/modules', 'Leads?x=1']) {
            const { context, recordRequests } = mockContext({ content: { module, recordId: '1' } });
            await assert.rejects(DeleteRecord.receive(context), /not a module API name/);
            assert.strictEqual(recordRequests().length, 0);
        }
    });

    it('CreateRecord: names the field Zoho refused', async () => {

        const { context } = mockContext({
            content: { module: 'Contracts', fields: rows({ Seats: 1 }) },
            answer: () => {
                const err = new Error('Request failed with status code 400');
                err.response = {
                    status: 400,
                    data: { data: [{
                        code: 'MANDATORY_NOT_FOUND',
                        details: { 'api_name': 'Name' },
                        message: 'required field not found',
                        status: 'error'
                    }] }
                };
                throw err;
            }
        });
        await assert.rejects(
            CreateRecord.receive(context),
            /MANDATORY_NOT_FOUND: required field not found \{"api_name":"Name"\}/
        );
    });

    it('GetRecord: fails when the record does not exist', async () => {

        const { context } = mockContext({ content: { module: 'Contracts', recordId: '1' }, answer: () => '' });
        await assert.rejects(GetRecord.receive(context), /Record 1 was not found/);
    });

    it('FindRecords: builds the criteria and reads one page', async () => {

        const { context, sent, recordRequests } = mockContext({
            content: {
                module: 'Contracts',
                outputType: 'array',
                filters: { AND: [
                    { name: 'Name', operator: 'starts_with', value: 'Acme (EU)' },
                    { name: 'Start_Date', operator: 'greater_equal', value: '2026-12-24T00:00:00.000Z' }
                ] }
            },
            answer: () => ({ data: [{ id: '1' }], info: { 'more_records': true } })
        });
        await FindRecords.receive(context);
        assert.strictEqual(recordRequests().length, 1);
        assert.strictEqual(recordRequests()[0].url, '/crm/v8/Contracts/search');
        assert.strictEqual(
            recordRequests()[0].params.criteria,
            '((Name:starts_with:Acme \\(EU\\))and(Start_Date:greater_equal:2026-12-24))'
        );
        assert.deepStrictEqual(sent, [{ data: { result: [{ id: '1' }], count: 1 }, port: 'out' }]);
    });

    it('FindRecords: a filter without a value is refused, no filter lists the module', async () => {

        const empty = mockContext({ content: { module: 'Contracts', filters: { AND: [{ name: 'Name', value: '' }] } } });
        await assert.rejects(FindRecords.receive(empty.context), /has no value/);

        const all = mockContext({ content: { module: 'Contracts', outputType: 'array' }, answer: () => '' });
        await FindRecords.receive(all.context);
        assert.strictEqual(all.recordRequests()[0].url, '/crm/v8/Contracts');
        assert.deepStrictEqual(all.sent, [{ data: {}, port: 'notFound' }]);
    });

    it('GenerateRecordOutput: offers the module fields, or the common ones for a module from a variable', async () => {

        const custom = mockContext({ content: { module: 'Contracts' } });
        await GenerateRecordOutput.receive(custom.context);
        const values = custom.sent[0].data.map(option => option.value);
        assert.ok(values.includes('id') && values.includes('Contract_Value'));

        const variable = mockContext({ content: { module: '{{{c54edd44}}}' } });
        await GenerateRecordOutput.receive(variable.context);
        assert.deepStrictEqual(
            variable.sent[0].data.map(option => option.value),
            Object.keys(records.COMMON_FIELDS)
        );
    });

    it('ListModules: a failure leaves the dropdown empty', async () => {

        const { context, sent } = mockContext({ properties: { isSource: true } });
        context.httpRequest.create = () => async () => {
            throw new Error('timeout');
        };
        await ListModules.receive(context);
        assert.deepStrictEqual(ListModules.toEditableSelectArray(sent[0].data), []);
    });

    it('ListModules: offers custom modules, but not the internal or read-only ones', () => {

        const module = (name, extra) => ({
            'api_name': name, 'plural_label': name, 'show_as_tab': true, editable: true, ...extra
        });
        const options = ListModules.toEditableSelectArray({ result: [
            module('Leads'),
            module('Contracts', { 'generated_type': 'custom' }),
            module('Quoted_Items', { 'show_as_tab': false }),
            module('Visits', { editable: false })
        ] });
        assert.deepStrictEqual(options.map(option => option.value), ['Leads', 'Contracts']);
    });

    describe('instant triggers', () => {

        const state = { channelId: '1000', token: 'secret' };
        const payload = { 'channel_id': '1000', token: 'secret', operation: 'update', ids: ['1', '2'] };
        const properties = { module: 'Contracts' };

        it('answer 403 to a notification without the channel token', async () => {

            const { context, sent, responses } = mockContext({
                webhook: { ...payload, token: 'x' }, state, properties
            });
            await UpdatedRecord.receive(context);
            assert.strictEqual(responses[0].status, 403);
            assert.strictEqual(sent.length, 0);
        });

        it('send each record, skip a deleted one and ignore other operations', async () => {

            const answer = ({ url }) => (url.endsWith('/1') ? '' : { data: [{ id: '2', Name: 'Acme' }] });
            const { context, sent } = mockContext({ webhook: payload, state, properties, answer });
            await UpdatedRecord.receive(context);
            assert.deepStrictEqual(sent, [{ data: { id: '2', Name: 'Acme' }, port: 'out' }]);

            const other = mockContext({ webhook: { ...payload, operation: 'insert' }, state, properties, answer });
            await UpdatedRecord.receive(other.context);
            assert.strictEqual(other.sent.length, 0);
        });

        it('send no record when one of them cannot be read, so the retry does not repeat any', async () => {

            const answer = ({ url }) => {
                if (url.endsWith('/2')) {
                    throw new Error('timeout');
                }
                return { data: [{ id: '1' }] };
            };
            const { context, sent } = mockContext({ webhook: payload, state, properties, answer });
            await assert.rejects(UpdatedRecord.receive(context), /timeout/);
            assert.strictEqual(sent.length, 0);
        });

        it('send the ID of a deleted record', async () => {

            const { context, sent } = mockContext({
                webhook: { ...payload, operation: 'delete', ids: ['9'], 'server_time': 1782000000000 }, state, properties
            });
            await DeletedRecord.receive(context);
            assert.deepStrictEqual(sent[0].data, {
                id: '9', module: 'Contracts', deletedTime: new Date(1782000000000).toISOString()
            });
        });
    });
});
