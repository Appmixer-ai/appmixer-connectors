'use strict';

const assert = require('assert');
const lib = require('../../lib');
const auth = require('../../auth');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const CreateLeadInCampaign = require('../../core/CreateLeadInCampaign/CreateLeadInCampaign');
const GetLead = require('../../core/GetLead/GetLead');
const DeleteLeadFromCampaign = require('../../core/DeleteLeadFromCampaign/DeleteLeadFromCampaign');
const FindCampaigns = require('../../core/FindCampaigns/FindCampaigns');
const MarkLeadInterested = require('../../core/MarkLeadInterested/MarkLeadInterested');
const SendEmail = require('../../core/SendEmail/SendEmail');
const UpsertContact = require('../../core/UpsertContact/UpsertContact');
const EmailReplied = require('../../core/EmailReplied/EmailReplied');
const ContactUnsubscribed = require('../../core/ContactUnsubscribed/ContactUnsubscribed');
const LeadAdded = require('../../core/LeadAdded/LeadAdded');
const NewActivity = require('../../core/NewActivity/NewActivity');

const API_KEY = 'key-1';
const BASIC = 'Basic ' + Buffer.from(':' + API_KEY).toString('base64');

function createContext(options = {}) {

    const { handler = () => ({ data: {} }), content, properties = {}, state = {}, webhook } = options;

    let stored = { ...state };
    const context = {
        auth: { apiKey: API_KEY },
        properties,
        state: stored,
        componentId: 'component-1',
        messages: {},
        requests: [],
        sent: [],
        responses: [],
        logs: [],
        CancelError: class CancelError extends Error {},
        config: {},
        flowDescriptor: { 'component-1': { label: 'Find' } },
        staticCache: { get: async () => null, set: async () => {} },
        lock: async () => ({ unlock: async () => {} }),
        log: async entry => context.logs.push(entry),
        getWebhookUrl: () => 'https://appmixer.example.com/flows/1/components/1',
        loadState: async () => ({ ...stored }),
        saveState: async value => {
            stored = { ...value };
            context.state = stored;
        },
        httpRequest: async request => {
            context.requests.push(request);
            return handler(request, context);
        },
        sendJson: async (data, port) => {
            context.sent.push({ data, port });
        },
        response: async (body, status) => {
            context.responses.push({ body, status: status || 200 });
        }
    };
    if (content) {
        context.messages.in = { content };
    }
    if (webhook) {
        context.messages.webhook = { content: webhook };
    }
    return context;
}

function httpError(status, data) {

    const err = new Error('Request failed with status code ' + status);
    err.response = { status, data };
    return err;
}

describe('lemlist', () => {

    describe('lib', () => {

        it('sends the API key as Basic auth with an empty username', () => {

            assert.deepStrictEqual(lib.authHeaders(API_KEY), { Authorization: BASIC });
        });

        it('resolves relative paths under /api and keeps the key on api.lemlist.com', () => {

            const context = createContext();
            assert.strictEqual(lib.resolveApiUrl(context, '/campaigns'), 'https://api.lemlist.com/api/campaigns');
            assert.strictEqual(lib.resolveApiUrl(context, 'team'), 'https://api.lemlist.com/api/team');
            assert.strictEqual(lib.resolveApiUrl(context, '/api/team?x=1'), 'https://api.lemlist.com/api/team?x=1');
            assert.strictEqual(
                lib.resolveApiUrl(context, 'https://api.lemlist.com/api/hooks'),
                'https://api.lemlist.com/api/hooks'
            );
            assert.throws(() => lib.resolveApiUrl(context, 'https://evil.example.com/api/team'), context.CancelError);
            assert.throws(() => lib.resolveApiUrl(context, '//evil.example.com/x'), context.CancelError);
            assert.throws(() => lib.resolveApiUrl(context, 'https://user:pw@api.lemlist.com/api'), context.CancelError);
        });

        it('names the status and the lemlist message in API errors', async () => {

            const context = createContext({ handler: () => { throw httpError(404, 'Campaign not found'); } });
            await assert.rejects(
                lib.apiRequest(context, { path: '/campaigns/cam_1' }),
                err => /lemlist API error 404: Campaign not found/.test(err.message) && err.response.status === 404
            );
        });

        it('drops empty query parameters', async () => {

            const context = createContext({ handler: () => ({ data: [] }) });
            await lib.apiRequest(context, { path: '/activities', params: { version: 'v2', type: '', campaignId: undefined } });
            assert.deepStrictEqual(context.requests[0].params, { version: 'v2' });
            assert.strictEqual(context.requests[0].url, 'https://api.lemlist.com/api/activities');
        });

        it('gives the second and later webhooks of a trigger their own URL', () => {

            const url = 'https://appmixer.example.com/flows/1/components/1';
            assert.strictEqual(lib.targetUrlFor(url, 'entityUnsubscribed', 0), url);
            assert.strictEqual(lib.targetUrlFor(url, 'variableUnsubscribed', 1), url + '?lemlistEvent=variableUnsubscribed');
            assert.strictEqual(lib.targetUrlFor(url + '?a=1', 'x', 1), url + '?a=1&lemlistEvent=x');
        });

        it('quotes CSV cells', () => {

            assert.strictEqual(lib.toCsv([{ a: 'x,y', b: 'say "hi"' }]), 'a,b\n"x,y","say ""hi"""');
            assert.strictEqual(lib.toCsv([]), '');
        });
    });

    describe('auth', () => {

        it('validates the key with GET /team', async () => {

            const context = createContext({ handler: () => ({ data: { _id: 'tea_1', name: 'Acme' } }) });
            context.apiKey = 'form-key';
            assert.strictEqual(await auth.definition.validate(context), true);
            assert.strictEqual(context.requests[0].url, 'https://api.lemlist.com/api/team');
            assert.strictEqual(context.requests[0].headers.Authorization, 'Basic ' + Buffer.from(':form-key').toString('base64'));
            const profile = await auth.definition.requestProfileInfo(context);
            assert.deepStrictEqual(profile, { id: 'tea_1', name: 'Acme', accountName: 'lemlist - Acme' });
        });

        it('rejects an invalid key', async () => {

            const context = createContext({ handler: () => { throw httpError(401, 'Unauthorized'); } });
            context.apiKey = 'bad';
            await assert.rejects(auth.definition.validate(context), /Invalid lemlist API key/);
        });
    });

    describe('actions', () => {

        it('MakeApiCall refuses other hosts before sending the key', async () => {

            const context = createContext({ content: { url: 'https://evil.example.com/steal', method: 'GET' } });
            await assert.rejects(MakeApiCall.receive(context), context.CancelError);
            assert.strictEqual(context.requests.length, 0);
        });

        it('MakeApiCall sends the auth header over user headers', async () => {

            const context = createContext({
                content: { url: '/team', method: 'GET', headers: JSON.stringify({ Authorization: 'x', 'X-A': '1' }), parameters: '{"version":"v2"}' },
                handler: () => ({ status: 200, headers: {}, data: { ok: true } })
            });
            await MakeApiCall.receive(context);
            assert.strictEqual(context.requests[0].headers.Authorization, BASIC);
            assert.strictEqual(context.requests[0].headers['X-A'], '1');
            assert.deepStrictEqual(context.requests[0].params, { version: 'v2' });
            assert.deepStrictEqual(context.sent[0].data, { statusCode: 200, headers: {}, body: { ok: true } });
        });

        it('CreateLeadInCampaign merges custom variables and the enrichment flags', async () => {

            const context = createContext({
                content: {
                    campaignId: 'cam_1', email: 'a@example.com', firstName: 'A', lastName: '',
                    customVariables: '{"size":"50"}', findEmail: true, deduplicate: false, updateStrategy: 'fillEmptyOnly'
                },
                handler: () => ({ data: { _id: 'lea_1', campaignId: 'cam_1' } })
            });
            await CreateLeadInCampaign.receive(context);
            const request = context.requests[0];
            assert.strictEqual(request.method, 'POST');
            assert.strictEqual(request.url, 'https://api.lemlist.com/api/campaigns/cam_1/leads/');
            assert.deepStrictEqual(request.data, { size: '50', email: 'a@example.com', firstName: 'A' });
            assert.deepStrictEqual(request.params, { updateStrategy: 'fillEmptyOnly', findEmail: true });
            assert.deepStrictEqual(context.sent[0], { data: { _id: 'lea_1', campaignId: 'cam_1' }, port: 'out' });
        });

        it('CreateLeadInCampaign explains a lead already in the campaign', async () => {

            const context = createContext({
                content: { campaignId: 'cam_1', email: 'a@example.com' },
                handler: () => { throw httpError(409, { error: 'Lead already in the campaign', code: 'LEAD_ALREADY_IN_CAMPAIGN' }); }
            });
            await assert.rejects(CreateLeadInCampaign.receive(context), err => err instanceof context.CancelError);
        });

        it('CreateLeadInCampaign needs an email or a LinkedIn URL', async () => {

            const context = createContext({ content: { campaignId: 'cam_1' } });
            await assert.rejects(CreateLeadInCampaign.receive(context), context.CancelError);
        });

        it('GetLead looks up by email and picks the lead of the campaign', async () => {

            const context = createContext({
                content: { lead: 'a@example.com', campaignId: 'cam_2' },
                handler: () => ({ data: [{ _id: 'lea_1', campaign: { id: 'cam_1' } }, { _id: 'lea_2', campaign: { id: 'cam_2' } }] })
            });
            await GetLead.receive(context);
            assert.deepStrictEqual(context.requests[0].params, { version: 'v2', email: 'a@example.com' });
            assert.strictEqual(context.sent[0].data['_id'], 'lea_2');
        });

        it('GetLead looks up by ID', async () => {

            const context = createContext({ content: { lead: 'lea_1' }, handler: () => ({ data: [] }) });
            await assert.rejects(GetLead.receive(context), context.CancelError);
            assert.deepStrictEqual(context.requests[0].params, { version: 'v2', id: 'lea_1' });
        });

        it('DeleteLeadFromCampaign removes or unsubscribes', async () => {

            const remove = createContext({ content: { campaignId: 'cam_1', leadId: 'lea_1', mode: 'remove' } });
            await DeleteLeadFromCampaign.receive(remove);
            assert.strictEqual(remove.requests[0].method, 'DELETE');
            assert.deepStrictEqual(remove.requests[0].params, { action: 'remove' });
            assert.deepStrictEqual(remove.sent[0], { data: {}, port: 'out' });

            const unsubscribe = createContext({ content: { campaignId: 'cam_1', leadId: 'lea_1', mode: 'unsubscribe' } });
            await DeleteLeadFromCampaign.receive(unsubscribe);
            assert.strictEqual(unsubscribe.requests[0].params, undefined);
        });

        it('FindCampaigns reads one page, filters by name and reports notFound', async () => {

            const campaigns = [{ _id: 'cam_1', name: 'Launch Q1', status: 'draft' }, { _id: 'cam_2', name: 'Other', status: 'draft' }];
            const context = createContext({ content: { name: 'launch', outputType: 'array' }, handler: () => ({ data: campaigns }) });
            await FindCampaigns.receive(context);
            assert.deepStrictEqual(context.requests[0].params, {
                version: 'v2', limit: 100, page: 1, sortBy: 'createdAt', sortOrder: 'desc'
            });
            assert.deepStrictEqual(context.sent[0].data, { result: [campaigns[0]], count: 1 });

            const none = createContext({ content: { name: 'zzz', outputType: 'array' }, handler: () => ({ data: { campaigns } }) });
            await FindCampaigns.receive(none);
            assert.deepStrictEqual(none.sent[0], { data: {}, port: 'notFound' });
        });

        it('MarkLeadInterested uses the campaign route or the all-campaigns route', async () => {

            const one = createContext({ content: { lead: 'a@example.com', campaignId: 'cam_1' }, handler: () => ({ data: { _id: 'lea_1' } }) });
            await MarkLeadInterested.receive(one);
            assert.strictEqual(one.requests[0].url, 'https://api.lemlist.com/api/campaigns/cam_1/leads/a%40example.com/interested');
            assert.deepStrictEqual(one.sent[0].data, { leads: [{ _id: 'lea_1' }], count: 1 });

            const all = createContext({ content: { lead: 'lea_1' }, handler: () => ({ data: [{ _id: 'lea_1' }, { _id: 'lea_2' }] }) });
            await MarkLeadInterested.receive(all);
            assert.strictEqual(all.requests[0].url, 'https://api.lemlist.com/api/leads/interested/lea_1');
            assert.strictEqual(all.sent[0].data.count, 2);
        });

        it('UpsertContact flattens the answer', async () => {

            const context = createContext({
                content: { email: 'a@example.com', customFields: '{"score":"8"}' },
                handler: () => ({ data: { success: true, data: { _id: 'ctc_1', emails: [{ value: 'a@example.com' }] }, warnings: [] } })
            });
            await UpsertContact.receive(context);
            assert.deepStrictEqual(context.requests[0].data, { score: '8', email: 'a@example.com' });
            assert.deepStrictEqual(context.sent[0].data, {
                _id: 'ctc_1', emails: [{ value: 'a@example.com' }], email: 'a@example.com', warnings: []
            });
        });

        it('SendEmail resolves the sender of the mailbox', async () => {

            const context = createContext({
                content: { mailboxId: 'usm_2', contactId: 'ctc_1', subject: 'Hi', message: '<p>Hi</p>', cc: 'x@example.com, y@example.com' },
                handler: request => {
                    if (request.url.endsWith('/senders')) {
                        return { data: { data: { senders: [
                            { userId: 'usr_1', channels: [{ type: 'email', id: 'usm_1', label: 'a@acme.com' }] },
                            { userId: 'usr_2', channels: [{ type: 'linkedin', id: 'li_1' }, { type: 'email', id: 'usm_2', label: 'b@acme.com' }] }
                        ] } } };
                    }
                    return { data: { ok: true, contactId: 'ctc_1' } };
                }
            });
            await SendEmail.receive(context);
            assert.deepStrictEqual(context.requests[1].data, {
                sendUserId: 'usr_2', sendUserEmail: 'b@acme.com', sendUserMailboxId: 'usm_2', contactId: 'ctc_1',
                subject: 'Hi', message: '<p>Hi</p>', cc: ['x@example.com', 'y@example.com']
            });
            assert.deepStrictEqual(context.sent[0].data, { ok: true, contactId: 'ctc_1' });
        });
    });

    describe('webhook triggers', () => {

        it('registers one webhook per type with a shared secret and deletes them on stop', async () => {

            let n = 0;
            const context = createContext({
                properties: { campaignId: 'cam_1' },
                handler: request => (request.method === 'POST' ? { data: { _id: 'hoo_' + (++n) } } : { data: {} })
            });
            await ContactUnsubscribed.start(context);
            const [first, second] = context.requests;
            assert.strictEqual(first.data.type, 'entityUnsubscribed');
            assert.strictEqual(first.data.targetUrl, 'https://appmixer.example.com/flows/1/components/1');
            assert.strictEqual(second.data.targetUrl, 'https://appmixer.example.com/flows/1/components/1?lemlistEvent=variableUnsubscribed');
            assert.strictEqual(first.data.secret, second.data.secret);
            assert.deepStrictEqual(first.params, { campaignId: 'cam_1' });
            assert.deepStrictEqual(context.state.hooks, [{ id: 'hoo_1', type: 'entityUnsubscribed' }, { id: 'hoo_2', type: 'variableUnsubscribed' }]);
            assert.strictEqual(context.state.secret, first.data.secret);

            await ContactUnsubscribed.stop(context);
            assert.deepStrictEqual(context.requests.slice(2).map(r => r.method + ' ' + r.url), [
                'DELETE https://api.lemlist.com/api/hooks/hoo_1',
                'DELETE https://api.lemlist.com/api/hooks/hoo_2'
            ]);
        });

        it('deletes the webhooks already made when a registration fails', async () => {

            const context = createContext({
                handler: request => {
                    if (request.method === 'POST' && request.data.type === 'variableUnsubscribed') {
                        throw httpError(400, 'Max webhooks reached');
                    }
                    return { data: { _id: 'hoo_1' } };
                }
            });
            await assert.rejects(ContactUnsubscribed.start(context), /Max webhooks reached/);
            assert.strictEqual(context.requests[2].method, 'DELETE');
            assert.strictEqual(context.requests[2].url, 'https://api.lemlist.com/api/hooks/hoo_1');
        });

        it('ignores a 404 when the webhook is already gone', async () => {

            const context = createContext({
                state: { hooks: [{ id: 'hoo_1' }], secret: 's' },
                handler: () => { throw httpError(404, 'Not found'); }
            });
            await EmailReplied.stop(context);
        });

        it('passes the isFirst filter', async () => {

            const context = createContext({ properties: { isFirst: true }, handler: () => ({ data: { _id: 'hoo_1' } }) });
            await EmailReplied.start(context);
            assert.deepStrictEqual(context.requests[0].params, { isFirst: true });
            assert.strictEqual(context.requests[0].data.type, 'emailsReplied');
        });

        it('rejects a call without the secret and emits an authentic one without it', async () => {

            const forged = createContext({ state: { secret: 'abc' }, webhook: { data: { _id: 'act_1', type: 'emailsReplied', secret: 'nope' } } });
            await EmailReplied.receive(forged);
            assert.strictEqual(forged.sent.length, 0);
            assert.strictEqual(forged.responses[0].status, 403);

            const missing = createContext({ state: {}, webhook: { data: { _id: 'act_1', secret: 'abc' } } });
            await EmailReplied.receive(missing);
            assert.strictEqual(missing.sent.length, 0);

            const authentic = createContext({ state: { secret: 'abc' }, webhook: { data: { _id: 'act_1', type: 'emailsReplied', secret: 'abc' } } });
            await EmailReplied.receive(authentic);
            assert.deepStrictEqual(authentic.sent[0], { data: { _id: 'act_1', type: 'emailsReplied' }, port: 'out' });
            assert.strictEqual(authentic.responses[0].status, 200);
        });

        it('emits a redelivered event once', async () => {

            const cache = {};
            const context = createContext({ state: { secret: 'abc' }, webhook: { data: { _id: 'act_1', secret: 'abc' } } });
            context.staticCache = { get: async key => cache[key], set: async (key, value) => { cache[key] = value; } };
            await EmailReplied.receive(context);
            await EmailReplied.receive(context);
            assert.strictEqual(context.sent.length, 1);
            assert.strictEqual(context.responses.length, 2);
        });

        it('test() emits the newest activity of the trigger types', async () => {

            const context = createContext({
                handler: request => {
                    if (request.params.type === 'entityUnsubscribed') {
                        return { data: [{ _id: 'act_1', type: 'entityUnsubscribed', createdAt: '2026-01-01T00:00:00.000Z', lead: {} }] };
                    }
                    return { data: [{ _id: 'act_2', type: 'variableUnsubscribed', createdAt: '2026-02-01T00:00:00.000Z' }] };
                }
            });
            await ContactUnsubscribed.test(context);
            assert.deepStrictEqual(context.sent[0].data, { _id: 'act_2', type: 'variableUnsubscribed', createdAt: '2026-02-01T00:00:00.000Z' });
            assert.deepStrictEqual(context.requests[0].params, { version: 'v2', type: 'entityUnsubscribed', limit: 1 });
        });

        it('test() throws when there is no activity yet', async () => {

            const context = createContext({ handler: () => ({ data: [] }) });
            await assert.rejects(EmailReplied.test(context), context.CancelError);
        });

        it('LeadAdded test() reshapes the newest lead of the campaign', async () => {

            const context = createContext({
                properties: { campaignId: 'cam_1' },
                handler: request => {
                    if (request.url.endsWith('/campaigns/cam_1/leads/')) {
                        return { data: [{ _id: 'lea_1', contactId: 'ctc_1', state: 'scanned', createdAt: '2026-01-01T00:00:00.000Z' }] };
                    }
                    return { data: [{ _id: 'lea_1', campaign: { id: 'cam_1', name: 'Launch' }, variables: { email: 'a@example.com', firstName: 'A' } }] };
                }
            });
            await LeadAdded.test(context);
            assert.deepStrictEqual(context.sent[0].data, {
                type: 'leadAdded', campaignId: 'cam_1', campaignName: 'Launch', leadId: 'lea_1', contactId: 'ctc_1',
                leadEmail: 'a@example.com', leadFirstName: 'A', createdAt: '2026-01-01T00:00:00.000Z'
            });

            const noCampaign = createContext();
            await assert.rejects(LeadAdded.test(noCampaign), noCampaign.CancelError);
        });
    });

    describe('NewActivity', () => {

        it('sets a baseline on the first tick without emitting', async () => {

            const context = createContext();
            await NewActivity.tick(context);
            assert.strictEqual(context.requests.length, 0);
            assert.ok(context.state.since);
            assert.deepStrictEqual(context.state.known, []);
        });

        it('emits new activities oldest first, skips known ones and advances the cursor', async () => {

            const context = createContext({
                properties: { type: 'emailsOpened' },
                state: { since: '2026-12-01T10:00:00.000Z', known: ['act_old'] },
                handler: () => ({ data: [
                    { _id: 'act_3', createdAt: '2026-12-01T10:02:00.000Z' },
                    { _id: 'act_old', createdAt: '2026-12-01T09:59:00.000Z' },
                    { _id: 'act_2', createdAt: '2026-12-01T10:01:00.000Z' }
                ] })
            });
            await NewActivity.tick(context);
            assert.deepStrictEqual(context.requests[0].params, {
                version: 'v2', type: 'emailsOpened', minDate: '2026-12-01T09:55:00.000Z', limit: 100, offset: 0
            });
            assert.deepStrictEqual(context.sent.map(s => s.data['_id']), ['act_2', 'act_3']);
            assert.strictEqual(context.state.since, '2026-12-01T10:02:00.000Z');
            assert.deepStrictEqual(context.state.known.sort(), ['act_2', 'act_3', 'act_old']);
        });

        it('keeps the state when lemlist answers nothing', async () => {

            const state = { since: '2026-12-01T10:00:00.000Z', known: ['act_1'] };
            const context = createContext({ state, handler: () => ({ data: [] }) });
            await NewActivity.tick(context);
            assert.deepStrictEqual(context.state, state);
            assert.strictEqual(context.sent.length, 0);
        });

        it('reads the next page when a page is full', async () => {

            const page = (from, n) => Array.from({ length: n }, (x, i) => ({ _id: 'act_' + (from + i), createdAt: '2026-12-01T10:01:00.000Z' }));
            const context = createContext({
                state: { since: '2026-12-01T10:00:00.000Z', known: [] },
                handler: request => ({ data: request.params.offset === 0 ? page(0, 100) : page(100, 3) })
            });
            await NewActivity.tick(context);
            assert.strictEqual(context.requests.length, 2);
            assert.strictEqual(context.requests[1].params.offset, 100);
            assert.strictEqual(context.sent.length, 103);
        });
    });
});
