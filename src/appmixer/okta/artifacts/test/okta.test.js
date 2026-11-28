'use strict';

const assert = require('assert');

const lib = require('../../lib');
const auth = require('../../auth');
const CreateUser = require('../../core/CreateUser/CreateUser');
const FindUsers = require('../../core/FindUsers/FindUsers');
const DeleteUser = require('../../core/DeleteUser/DeleteUser');
const DeactivateUser = require('../../core/DeactivateUser/DeactivateUser');
const AddUserToGroup = require('../../core/AddUserToGroup/AddUserToGroup');
const AssignUserToApp = require('../../core/AssignUserToApp/AssignUserToApp');
const ListGroups = require('../../core/ListGroups/ListGroups');
const MakeApiCall = require('../../core/MakeApiCall/MakeApiCall');
const UserCreated = require('../../core/UserCreated/UserCreated');
const UserAddedToGroup = require('../../core/UserAddedToGroup/UserAddedToGroup');

class CancelError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CancelError';
    }
}

const ORIGIN = 'https://acme.okta.com';

const httpError = (status, headers = {}) => {
    const err = new Error('Request failed with status ' + status);
    err.response = { status, headers, data: {} };
    return err;
};

// A response of an Error makes httpRequest reject with it.
const createContext = ({ content = {}, properties = {}, state = {}, responses = [], account } = {}) => {

    const context = {
        auth: account || { domain: 'acme.okta.com', apiToken: '00token' },
        config: {},
        properties,
        state: { ...state },
        componentId: 'component-1',
        messages: { in: { content } },
        CancelError,
        requests: [],
        sent: [],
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
        async log() {},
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
        }
    };
    return context;
};

const event = (uuid, extra = {}) => ({
    uuid,
    published: '2026-11-28T10:00:00.000Z',
    eventType: 'user.lifecycle.create',
    displayMessage: 'Create Okta user',
    severity: 'INFO',
    outcome: { result: 'SUCCESS', reason: null },
    actor: { id: '00uadmin', type: 'User', alternateId: 'admin@example.com', displayName: 'Admin', detailEntry: null },
    target: [{ id: '00unew', type: 'User', alternateId: 'new@example.com', displayName: 'New User', detailEntry: null }],
    ...extra
});

describe('okta', () => {

    describe('domain (part of the request host)', () => {

        it('accepts Okta org domains', () => {

            assert.strictEqual(lib.oktaOrigin('acme.okta.com'), 'https://acme.okta.com');
            assert.strictEqual(lib.oktaOrigin('dev-123456.okta.com'), 'https://dev-123456.okta.com');
            assert.strictEqual(lib.oktaOrigin('acme.oktapreview.com'), 'https://acme.oktapreview.com');
            assert.strictEqual(lib.oktaOrigin('acme.okta-emea.com'), 'https://acme.okta-emea.com');
        });

        it('refuses anything else, as typed', () => {

            for (const value of [
                'evil.example/x?', 'https://acme.okta.com', 'acme.okta.com/', 'acme.okta.com.evil.example',
                'evil.example#.okta.com', 'acme.okta.com:8443', 'okta.com', 'login.acme.com', 'acme-admin.okta.com',
                '', undefined
            ]) {
                assert.throws(() => lib.oktaOrigin(value), /Okta/, String(value));
            }
        });

        it('makes no request at login with an invalid domain', async () => {

            const context = { domain: 'evil.example/x?', apiToken: '00token', requests: [] };
            context.httpRequest = async (options) => {
                context.requests.push(options);
                return { data: {} };
            };
            await assert.rejects(() => auth.definition.validate(context), /Invalid Okta domain/);
            await assert.rejects(() => auth.definition.requestProfileInfo(context), /Invalid Okta domain/);
            assert.strictEqual(context.requests.length, 0);
        });

        it('makes no request from a component when the stored domain is invalid', async () => {

            const context = createContext({
                account: { domain: 'evil.example/x?', apiToken: '00token' },
                content: { firstName: 'Isaac', lastName: 'Brock', email: 'isaac@example.com' }
            });
            await assert.rejects(() => CreateUser.receive(context), CancelError);
            assert.strictEqual(context.requests.length, 0);
        });

        it('sends the token as SSWS to the org', async () => {

            const context = { domain: 'acme.okta.com', apiToken: '00token', requests: [] };
            context.httpRequest = async (options) => {
                context.requests.push(options);
                return { data: { id: '00uadmin', profile: { login: 'admin@example.com' } } };
            };
            const profile = await auth.definition.requestProfileInfo(context);
            assert.strictEqual(context.requests[0].url, ORIGIN + '/api/v1/users/me');
            assert.strictEqual(context.requests[0].headers.Authorization, 'SSWS 00token');
            assert.strictEqual(profile.name, 'admin@example.com (acme.okta.com)');
        });
    });

    describe('CreateUser', () => {

        it('defaults login to email and sends password and activate', async () => {

            const context = createContext({
                content: {
                    firstName: 'Isaac', lastName: 'Brock', email: 'isaac@example.com', title: 'Director',
                    password: 'S3cret!pass', activate: true, additionalProfile: '{"city": "San Francisco", "title": "x"}'
                },
                responses: [{ data: { id: '00unew', status: 'ACTIVE', profile: { login: 'isaac@example.com' }, _links: {} } }]
            });
            await CreateUser.receive(context);
            const req = context.requests[0];
            assert.strictEqual(req.method, 'POST');
            assert.strictEqual(req.url, ORIGIN + '/api/v1/users');
            assert.deepStrictEqual(req.params, { activate: 'true' });
            assert.deepStrictEqual(req.data.profile, {
                city: 'San Francisco', title: 'Director', login: 'isaac@example.com', email: 'isaac@example.com',
                firstName: 'Isaac', lastName: 'Brock'
            });
            assert.deepStrictEqual(req.data.credentials, { password: { value: 'S3cret!pass' } });
            assert.strictEqual(context.sent[0].data.id, '00unew');
            assert.ok(!Object.keys(context.sent[0].data).includes('_links'));
        });
    });

    describe('FindUsers', () => {

        it('builds an exact filter from login, email and status', async () => {

            const context = createContext({
                content: { login: 'a"b@example.com', status: 'ACTIVE', outputType: 'array' },
                responses: [{ data: [{ id: '00u1', status: 'ACTIVE', profile: { login: 'a"b@example.com' } }] }]
            });
            await FindUsers.receive(context);
            assert.deepStrictEqual(context.requests[0].params, {
                limit: 200,
                filter: 'profile.login eq "a\\"b@example.com" and status eq "ACTIVE"'
            });
            assert.strictEqual(context.sent[0].data.count, 1);
        });

        it('refuses mixing a simple query with a filter', async () => {

            const context = createContext({ content: { query: 'isa', status: 'ACTIVE' } });
            await assert.rejects(() => FindUsers.receive(context), CancelError);
            assert.strictEqual(context.requests.length, 0);
        });

        it('sends notFound on an empty page', async () => {

            const context = createContext({ content: { query: 'nobody' }, responses: [{ data: [] }] });
            await FindUsers.receive(context);
            assert.deepStrictEqual(context.sent, [{ data: {}, port: 'notFound' }]);
        });
    });

    describe('DeleteUser', () => {

        it('deactivates first, then deletes, a user who is not deprovisioned', async () => {

            const context = createContext({
                content: { userId: '00u1' },
                responses: [{ data: { id: '00u1', status: 'ACTIVE' } }, { status: 204 }, { status: 204 }]
            });
            await DeleteUser.receive(context);
            assert.deepStrictEqual(context.requests.map(r => r.method), ['GET', 'DELETE', 'DELETE']);
            assert.deepStrictEqual(context.sent, [{ data: {}, port: 'out' }]);
        });

        it('deletes a deprovisioned user with one call', async () => {

            const context = createContext({
                content: { userId: '00u1' },
                responses: [{ data: { id: '00u1', status: 'DEPROVISIONED' } }, { status: 204 }]
            });
            await DeleteUser.receive(context);
            assert.deepStrictEqual(context.requests.map(r => r.method), ['GET', 'DELETE']);
        });

        it('refuses an ID that would change the path', async () => {

            const context = createContext({ content: { userId: '../groups/00g1' } });
            await assert.rejects(() => DeleteUser.receive(context), CancelError);
            assert.strictEqual(context.requests.length, 0);
        });
    });

    describe('lifecycle and memberships', () => {

        it('DeactivateUser posts the lifecycle call and reads the user back', async () => {

            const context = createContext({
                content: { userId: '00u1', sendEmail: false },
                responses: [{ data: {} }, { data: { id: '00u1', status: 'DEPROVISIONED', profile: {} } }]
            });
            await DeactivateUser.receive(context);
            assert.strictEqual(context.requests[0].url, ORIGIN + '/api/v1/users/00u1/lifecycle/deactivate');
            assert.deepStrictEqual(context.requests[0].params, { sendEmail: 'false' });
            assert.strictEqual(context.sent[0].data.status, 'DEPROVISIONED');
        });

        it('AddUserToGroup puts the membership', async () => {

            const context = createContext({ content: { groupId: '00g1', userId: '00u1' }, responses: [{ status: 204 }] });
            await AddUserToGroup.receive(context);
            assert.strictEqual(context.requests[0].method, 'PUT');
            assert.strictEqual(context.requests[0].url, ORIGIN + '/api/v1/groups/00g1/users/00u1');
            assert.deepStrictEqual(context.sent[0].data, { groupId: '00g1', userId: '00u1' });
        });

        it('AssignUserToApp sends the user and the optional app username', async () => {

            const context = createContext({
                content: { appId: '0oa1', userId: '00u1', userName: 'isaac' },
                responses: [{ data: { id: '00u1', scope: 'USER', status: 'ACTIVE', credentials: { userName: 'isaac' } } }]
            });
            await AssignUserToApp.receive(context);
            assert.deepStrictEqual(context.requests[0].data, { id: '00u1', scope: 'USER', credentials: { userName: 'isaac' } });
            assert.strictEqual(context.sent[0].data.appId, '0oa1');
            assert.strictEqual(context.sent[0].data.credentials.userName, 'isaac');
        });
    });

    describe('ListGroups (picker source)', () => {

        it('answers an empty list instead of an error for the designer', async () => {

            const context = createContext({ properties: { isSource: true }, responses: [httpError(500)] });
            await ListGroups.receive(context);
            assert.deepStrictEqual(context.sent[0].data, { result: [], count: 0 });
        });

        it('caches picker calls', async () => {

            const page = { data: [{ id: '00g1', type: 'OKTA_GROUP', profile: { name: 'Sales' } }] };
            const context = createContext({ properties: { isSource: true }, responses: [page] });
            await ListGroups.receive(context);
            await ListGroups.receive(context);
            assert.strictEqual(context.requests.length, 1);
            assert.deepStrictEqual(ListGroups.toSelectArray(context.sent[1].data), [{ label: 'Sales', value: '00g1' }]);
        });
    });

    describe('MakeApiCall', () => {

        it('resolves paths on the org and parses key-value inputs', async () => {

            const context = createContext({
                content: { url: '/users', method: 'GET', parameters: '{"limit":"1"}', headers: '{"X-Test":"1"}' },
                responses: [{ data: [] }]
            });
            await MakeApiCall.receive(context);
            const req = context.requests[0];
            assert.strictEqual(req.url, ORIGIN + '/api/v1/users');
            assert.deepStrictEqual(req.params, { limit: '1' });
            assert.strictEqual(req.headers['X-Test'], '1');
            assert.strictEqual(req.headers.Authorization, 'SSWS 00token');
        });

        it('never sends the token to another host', async () => {

            for (const url of ['https://evil.example/api/v1/users', '//evil.example/x', 'https://user:pw@acme.okta.com/api/v1/users']) {
                const context = createContext({ content: { url, method: 'GET' } });
                await assert.rejects(() => MakeApiCall.receive(context), CancelError, url);
                assert.strictEqual(context.requests.length, 0, url);
            }
        });

        it('the user cannot override the Authorization header', async () => {

            const context = createContext({
                content: { url: '/api/v1/users/me', method: 'GET', headers: '{"Authorization":"Bearer other"}' },
                responses: [{ data: {} }]
            });
            await MakeApiCall.receive(context);
            assert.strictEqual(context.requests[0].headers.Authorization, 'SSWS 00token');
        });
    });

    describe('System Log triggers', () => {

        const NEXT1 = ORIGIN + '/api/v1/logs?after=cursor1';
        const NEXT2 = ORIGIN + '/api/v1/logs?after=cursor2';
        const link = next => ({ link: '<' + ORIGIN + '/api/v1/logs?self>; rel="self", <' + next + '>; rel="next"' });

        it('start() remembers the moment the flow started', async () => {

            const context = createContext();
            await UserCreated.start(context);
            assert.ok(context.state.since);
            assert.strictEqual(context.state.next, null);
            assert.strictEqual(context.requests.length, 0);
        });

        it('first tick polls since start, emits the events and keeps the next link', async () => {

            const context = createContext({
                state: { filter: lib.eventFilter('user.lifecycle.create'), since: '2026-11-28T10:00:00.000Z', next: null, seen: [] },
                responses: [{ data: [event('e1'), event('e2')], headers: link(NEXT1) }]
            });
            await UserCreated.tick(context);
            const req = context.requests[0];
            assert.strictEqual(req.url, ORIGIN + '/api/v1/logs');
            assert.deepStrictEqual(req.params, {
                since: '2026-11-28T10:00:00.000Z',
                filter: 'eventType eq "user.lifecycle.create" and outcome.result eq "SUCCESS"',
                sortOrder: 'ASCENDING',
                limit: 1000
            });
            assert.deepStrictEqual(context.sent.map(s => s.data.uuid), ['e1', 'e2']);
            assert.strictEqual(context.sent[0].data.user.id, '00unew');
            assert.strictEqual(context.sent[0].data.actor.alternateId, 'admin@example.com');
            assert.strictEqual(context.state.next, NEXT1);
        });

        it('later ticks follow the next link and drop an event seen already', async () => {

            const context = createContext({
                state: { filter: lib.eventFilter('user.lifecycle.create'), since: 'x', next: NEXT1, seen: ['e2'] },
                responses: [{ data: [event('e2'), event('e3')], headers: link(NEXT2) }]
            });
            await UserCreated.tick(context);
            assert.strictEqual(context.requests[0].url, NEXT1);
            assert.strictEqual(context.requests[0].params, undefined);
            assert.deepStrictEqual(context.sent.map(s => s.data.uuid), ['e3']);
            assert.strictEqual(context.state.next, NEXT2);
        });

        it('an empty page keeps polling from the new cursor without emitting', async () => {

            const context = createContext({
                state: { filter: lib.eventFilter('user.lifecycle.create'), since: 'x', next: NEXT1, seen: ['e2'] },
                responses: [{ data: [], headers: link(NEXT2) }]
            });
            await UserCreated.tick(context);
            assert.strictEqual(context.sent.length, 0);
            assert.strictEqual(context.state.next, NEXT2);
            assert.deepStrictEqual(context.state.seen, ['e2']);
        });

        it('reads further pages in one tick when a page is full', async () => {

            const full = Array.from({ length: lib.LOG_PAGE_SIZE }, (_, i) => event('p1-' + i));
            const context = createContext({
                state: { filter: lib.eventFilter('user.lifecycle.create'), since: 'x', next: NEXT1, seen: [] },
                responses: [{ data: full, headers: link(NEXT2) }, { data: [event('p2-0')], headers: link(NEXT1 + 'b') }]
            });
            await UserCreated.tick(context);
            assert.strictEqual(context.requests.length, 2);
            assert.strictEqual(context.sent.length, lib.LOG_PAGE_SIZE + 1);
            assert.strictEqual(context.state.next, NEXT1 + 'b');
        });

        it('refuses a next link on another host', async () => {

            const context = createContext({
                state: { filter: lib.eventFilter('user.lifecycle.create'), since: 'x', next: 'https://evil.example/api/v1/logs', seen: [] }
            });
            await assert.rejects(() => UserCreated.tick(context), CancelError);
            assert.strictEqual(context.requests.length, 0);
        });

        it('starts again from now when the configured group changed', async () => {

            const context = createContext({
                properties: { groupId: '00g2' },
                state: { filter: lib.eventFilter('group.user_membership.add', { targetId: '00g1' }), since: 'old', next: NEXT1, seen: [] },
                responses: [{ data: [], headers: link(NEXT2) }]
            });
            await UserAddedToGroup.tick(context);
            assert.strictEqual(context.requests[0].url, ORIGIN + '/api/v1/logs');
            assert.strictEqual(
                context.requests[0].params.filter,
                'eventType eq "group.user_membership.add" and outcome.result eq "SUCCESS" and target.id eq "00g2"'
            );
            assert.notStrictEqual(context.requests[0].params.since, 'old');
        });

        it('UserAddedToGroup emits the group of the membership', async () => {

            const membership = event('m1', {
                eventType: 'group.user_membership.add',
                target: [
                    { id: '00unew', type: 'User', alternateId: 'new@example.com', displayName: 'New User' },
                    { id: '00g1', type: 'UserGroup', alternateId: 'unknown', displayName: 'Sales' }
                ]
            });
            const context = createContext({
                state: { filter: lib.eventFilter('group.user_membership.add'), since: 'x', next: NEXT1, seen: [] },
                responses: [{ data: [membership], headers: link(NEXT2) }]
            });
            await UserAddedToGroup.tick(context);
            assert.strictEqual(context.sent[0].data.group.id, '00g1');
            assert.strictEqual(context.sent[0].data.user.id, '00unew');
        });

        it('refuses a group ID that would change the filter', async () => {

            const context = createContext({ properties: { groupId: '00g1" or eventType sw "' } });
            await assert.rejects(() => UserAddedToGroup.tick(context), CancelError);
            assert.strictEqual(context.requests.length, 0);
        });

        it('test() emits the newest event read-only, and throws when there is none', async () => {

            const context = createContext({ responses: [{ data: [event('e9')] }] });
            await UserCreated.test(context);
            assert.deepStrictEqual(context.requests[0].params, {
                filter: 'eventType eq "user.lifecycle.create" and outcome.result eq "SUCCESS"',
                sortOrder: 'DESCENDING',
                limit: 1
            });
            assert.strictEqual(context.sent[0].data.uuid, 'e9');
            assert.deepStrictEqual(context.state, {});

            const empty = createContext({ responses: [{ data: [] }] });
            await assert.rejects(() => UserCreated.test(empty), CancelError);
        });

        it('retries once after a 429', async function() {

            this.timeout(10000);

            const reset = Math.floor(Date.now() / 1000);
            const context = createContext({
                responses: [httpError(429, { 'x-rate-limit-reset': String(reset) }), { data: [event('e1')] }]
            });
            await UserCreated.test(context);
            assert.strictEqual(context.requests.length, 2);
            assert.strictEqual(context.sent[0].data.uuid, 'e1');
        });
    });
});
