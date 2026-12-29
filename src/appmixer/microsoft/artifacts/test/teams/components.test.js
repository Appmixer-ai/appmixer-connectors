'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const testUtils = require('../../../../../../test/utils.js');

const TEAMS = path.join(__dirname, '../../../teams');
const load = (name) => require(path.join(TEAMS, name, `${name}.js`));
const lib = require(path.join(TEAMS, 'lib.js'));
const commons = require(path.join(TEAMS, 'commons.js'));
const SCHEMAS = require(path.join(TEAMS, 'item-schemas.json'));

const BASE = 'https://graph.microsoft.com/v1.0';
const CHANNEL = '19:4a95f7d8db4c4e7fae857bcebe0623e6@thread.tacv2';
const CHAT = '19:2da4c29f6d7041eca70b638b43d45437@thread.v2';
const TEAM = 'fbe2bf47-16c8-47cf-b4a5-4b9b187c508b';
const ME = '8ea0e38b-efb3-4757-924a-5f94061cf8c2';
const enc = encodeURIComponent;

const graphFailure = (status, headers = {}) => {
    const error = new Error(`Request failed with status code ${status}`);
    error.response = { status, headers, data: { error: { code: 'Err' + status, message: 'Graph says no' } } };
    return error;
};

describe('microsoft.teams components', function() {

    let context;

    beforeEach(function() {
        context = testUtils.createMockContext();
        context.auth = { accessToken: 'token-1' };
        context.properties = {};
        context.messages = { in: { content: {} } };
    });

    const request = (n = 0) => context.httpRequest.getCall(n).args[0];

    describe('commons.makeRequest', function() {

        it('retries a throttled request, honouring Retry-After', async function() {
            context.httpRequest.onFirstCall().rejects(graphFailure(429, { 'retry-after': '0' }));
            context.httpRequest.onSecondCall().resolves({ data: { ok: true } });

            const { data } = await commons.makeRequest(context, { path: '/me' });

            assert.deepStrictEqual(data, { ok: true });
            assert.strictEqual(context.httpRequest.callCount, 2);
            assert.strictEqual(request().headers.Authorization, 'Bearer token-1');
        });

        it('gives up after three retries and surfaces the Graph error and its status', async function() {
            context.httpRequest.rejects(graphFailure(429, { 'retry-after': '0' }));

            await assert.rejects(commons.makeRequest(context, { path: '/me' }), (error) => {
                assert.match(error.message, /Err429: Graph says no/);
                assert.strictEqual(commons.statusOf(error), 429);
                return true;
            });
            assert.strictEqual(context.httpRequest.callCount, 4);
        });
    });

    describe('lib', function() {

        it('writes RFC 4180 CSV cells by header column', async function() {
            context.saveFileStream = async (name, buffer) => {
                context.savedCsv = buffer.toString('utf8');
                return { fileId: 'file-1' };
            };
            await lib.sendArrayOutput({ context, outputType: 'file', records: [
                { id: '1', body: { content: 'a, "b"' }, subject: 'x\ny' },
                { subject: 'only subject', id: '2' }
            ] });

            assert.strictEqual(context.savedCsv, [
                'id,body,subject',
                '1,"{""content"":""a, \\""b\\""""}","x\ny"',
                '2,,only subject'
            ].join('\n'));
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{ fileId: 'file-1' }, 'out']);
        });

        it('sends every output type once', async function() {
            const records = [{ id: 'a' }, { id: 'b' }];

            await lib.sendArrayOutput({ context, outputType: 'array', records });
            assert.deepStrictEqual(context.sendJson.lastCall.args, [{ result: records, count: 2 }, 'out']);
            assert.strictEqual(context.sendJson.callCount, 1);

            await lib.sendArrayOutput({ context, outputType: 'object', records });
            assert.strictEqual(context.sendJson.callCount, 3);
            assert.deepStrictEqual(context.sendJson.lastCall.args, [{ id: 'b', index: 1, count: 2 }, 'out']);

            await lib.sendArrayOutput({ context, outputType: 'first', records });
            assert.deepStrictEqual(context.sendJson.lastCall.args, [{ id: 'a', index: 0, count: 2 }, 'out']);
        });

        it('encodes every ID in a message path', function() {
            assert.strictEqual(
                lib.messagePath({ location: 'channel', teamId: TEAM, channelId: CHANNEL, messageId: '2', parentMessageId: '1' }),
                `/teams/${TEAM}/channels/${enc(CHANNEL)}/messages/1/replies/2`
            );
            assert.strictEqual(
                lib.messagePath({ location: 'chat', chatId: CHAT, messageId: '5', chatPrefix: '/users/me-1' }),
                `/users/me-1/chats/${enc(CHAT)}/messages/5`
            );
        });

        it('compares secrets in constant time and fails closed', function() {
            assert.strictEqual(lib.isAuthenticSecret('abc', 'abc'), true);
            assert.strictEqual(lib.isAuthenticSecret('abc', 'abd'), false);
            assert.strictEqual(lib.isAuthenticSecret('abc', 'abcd'), false);
            assert.strictEqual(lib.isAuthenticSecret(undefined, undefined), false);
            assert.strictEqual(lib.isAuthenticSecret('', ''), false);
        });

        it('skips system events and, when asked, the user\'s own messages', function() {
            const own = { messageType: 'message', from: { user: { id: ME } } };
            assert.strictEqual(lib.shouldEmitMessage(own, true, ME), false);
            assert.strictEqual(lib.shouldEmitMessage(own, false, ME), true);
            assert.strictEqual(lib.shouldEmitMessage({ messageType: 'systemEventMessage' }, false, ME), false);
        });
    });

    describe('dynamic sources', function() {

        it('ListTeams caches the source call and returns [] on error', async function() {
            context.properties = { isSource: true };
            context.httpRequest.resolves({ data: { value: [{ id: TEAM, displayName: 'Marketing' }] } });

            await load('ListTeams').receive(context);
            await load('ListTeams').receive(context);

            assert.strictEqual(context.httpRequest.callCount, 1, 'the second call is served from the cache');
            assert.deepStrictEqual(context.sendJson.lastCall.args[0], { items: [{ id: TEAM, displayName: 'Marketing' }] });
            assert.deepStrictEqual(
                load('ListTeams').toSelectArray(context.sendJson.lastCall.args[0]),
                [{ label: 'Marketing', value: TEAM }]
            );

            context = testUtils.createMockContext({ auth: { accessToken: 'token-2' }, properties: { isSource: true } });
            context.httpRequest.rejects(graphFailure(500));
            await load('ListTeams').receive(context);
            assert.deepStrictEqual(context.sendJson.lastCall.args, [{ items: [] }, 'out']);
        });

        it('ListTeams outside a source call lets the error reach the flow', async function() {
            context.httpRequest.rejects(graphFailure(403));
            await assert.rejects(load('ListTeams').receive(context), /Err403/);
        });

        it('ListChannels returns [] without a team and reads one page of the team', async function() {
            context.properties = { isSource: true };
            await load('ListChannels').receive(context);
            assert.deepStrictEqual(context.sendJson.lastCall.args, [{ items: [] }, 'out']);
            assert.strictEqual(context.httpRequest.callCount, 0);

            context.messages.in.content = { teamId: TEAM };
            context.httpRequest.resolves({ data: { value: [{ id: CHANNEL, displayName: 'General' }], '@odata.nextLink': 'x' } });
            await load('ListChannels').receive(context);
            assert.strictEqual(context.httpRequest.callCount, 1);
            assert.strictEqual(request().url, `${BASE}/teams/${TEAM}/channels`);
            assert.deepStrictEqual(load('ListChannels').channelsToSelectArray(context.sendJson.lastCall.args[0]),
                [{ label: 'General', value: CHANNEL }]);
        });

        it('ListChats labels chats by topic or members, falling back to the plain listing', async function() {
            context.httpRequest.onFirstCall().rejects(graphFailure(400));
            context.httpRequest.onSecondCall().resolves({ data: { value: [
                { id: CHAT, topic: 'Falcon', chatType: 'group' },
                { id: '19:abcdefghijklmnop@unq.gbl.spaces', chatType: 'oneOnOne' }
            ] } });

            await load('ListChats').receive(context);

            assert.strictEqual(request(0).params.$expand, 'members');
            assert.strictEqual(request(1).params.$expand, undefined);
            const options = load('ListChats').toSelectArray(context.sendJson.lastCall.args[0]);
            assert.deepStrictEqual(options[0], { label: 'Falcon', value: CHAT });
            assert.match(options[1].label, /^oneOnOne 19:abcdefghi/);
        });
    });

    describe('Find components', function() {

        it('FindChannelMessages reads one page of 50 and does not follow nextLink', async function() {
            context.messages.in.content = { teamId: TEAM, channelId: CHANNEL, outputType: 'array' };
            context.httpRequest.resolves({ data: { value: [{ id: '1' }], '@odata.nextLink': `${BASE}/next` } });

            await load('FindChannelMessages').receive(context);

            assert.strictEqual(context.httpRequest.callCount, 1);
            assert.strictEqual(request().url, `${BASE}/teams/${TEAM}/channels/${enc(CHANNEL)}/messages`);
            assert.deepStrictEqual(request().params, { $top: 50 });
            assert.deepStrictEqual(context.sendJson.lastCall.args, [{ result: [{ id: '1' }], count: 1 }, 'out']);
        });

        it('FindChannelMessages sends notFound for an empty channel and checks its inputs', async function() {
            context.messages.in.content = { teamId: TEAM, channelId: CHANNEL, outputType: 'array' };
            context.httpRequest.resolves({ data: { value: [] } });
            await load('FindChannelMessages').receive(context);
            assert.deepStrictEqual(context.sendJson.lastCall.args, [{}, 'notFound']);

            context.messages.in.content = { teamId: TEAM };
            await assert.rejects(load('FindChannelMessages').receive(context), { name: 'CancelError', message: 'Channel is required!' });
        });

        it('Find components emit output port options from ITEM_SCHEMA without calling Graph', async function() {
            for (const name of ['FindTeams', 'FindChannels', 'FindChannelMessages', 'FindMessageReplies', 'FindChats', 'FindTeamMembers']) {
                context = testUtils.createMockContext({ properties: { generateOutputPortOptions: true } });
                context.messages = { in: { content: { outputType: 'array' } } };
                await load(name).receive(context);
                const [options] = context.sendJson.lastCall.args;
                assert.strictEqual(options[0].value, 'result', name);
                assert.deepStrictEqual(options[0].schema.items.properties, load(name).ITEM_SCHEMA.properties, name);
                assert.strictEqual(context.httpRequest.callCount, 0, name);
            }
        });

        it('FindChannels filters by membership type in Graph and by name here', async function() {
            context.messages.in.content = { teamId: TEAM, membershipType: 'private', displayName: 'ops', outputType: 'array' };
            context.httpRequest.resolves({ data: { value: [{ id: 'a', displayName: 'DevOps' }, { id: 'b', displayName: 'Sales' }] } });

            await load('FindChannels').receive(context);

            assert.strictEqual(request().params.$filter, 'membershipType eq \'private\'');
            assert.deepStrictEqual(context.sendJson.lastCall.args[0].result, [{ id: 'a', displayName: 'DevOps' }]);

            context.messages.in.content = { teamId: TEAM, membershipType: 'x\' or true', outputType: 'array' };
            await assert.rejects(load('FindChannels').receive(context), { name: 'CancelError' });
        });

        it('FindChats asks for the newest 50 chats and filters them by type and topic', async function() {
            context.messages.in.content = { chatType: 'group', topic: 'fal', outputType: 'array' };
            context.httpRequest.resolves({ data: { value: [
                { id: '1', chatType: 'group', topic: 'Falcon' },
                { id: '2', chatType: 'oneOnOne' },
                { id: '3', chatType: 'group', topic: 'Eagle' }
            ] } });

            await load('FindChats').receive(context);

            assert.strictEqual(request().params.$top, 50);
            assert.strictEqual(request().params.$orderby, 'lastMessagePreview/createdDateTime desc');
            assert.deepStrictEqual(context.sendJson.lastCall.args[0].result.map(chat => chat.id), ['1']);
        });

        it('FindTeamMembers reads up to 999 members and filters by role and text', async function() {
            context.messages.in.content = { teamId: TEAM, role: 'member', search: 'rob', outputType: 'array' };
            context.httpRequest.resolves({ data: { value: [
                { id: 'm1', displayName: 'Robin Kline', roles: [] },
                { id: 'm2', displayName: 'Rob Owner', roles: ['owner'] },
                { id: 'm3', displayName: 'Alex', email: 'rob@contoso.com', roles: [] }
            ] } });

            await load('FindTeamMembers').receive(context);

            assert.strictEqual(request().params.$top, 999);
            assert.deepStrictEqual(context.sendJson.lastCall.args[0].result.map(member => member.id), ['m1', 'm3']);
        });

        it('FindMessageReplies reads one page of the replies of a message', async function() {
            context.messages.in.content = { teamId: TEAM, channelId: CHANNEL, messageId: '17', outputType: 'first' };
            context.httpRequest.resolves({ data: { value: [{ id: '18', replyToId: '17' }] } });

            await load('FindMessageReplies').receive(context);

            assert.strictEqual(request().url, `${BASE}/teams/${TEAM}/channels/${enc(CHANNEL)}/messages/17/replies`);
            assert.deepStrictEqual(context.sendJson.lastCall.args, [{ id: '18', replyToId: '17', index: 0, count: 1 }, 'out']);
        });
    });

    describe('message actions', function() {

        it('SendChannelMessage posts a root message with subject and importance', async function() {
            context.messages.in.content = { teamId: TEAM, channelId: CHANNEL, content: '<b>Hi</b>', contentType: 'html',
                subject: 'News', importance: 'high' };
            context.httpRequest.resolves({ data: { id: '1' } });

            await load('SendChannelMessage').receive(context);

            assert.strictEqual(request().url, `${BASE}/teams/${TEAM}/channels/${enc(CHANNEL)}/messages`);
            assert.deepStrictEqual(request().data, { body: { contentType: 'html', content: '<b>Hi</b>' }, subject: 'News', importance: 'high' });
        });

        it('SendChannelMessage replies in a thread without a subject', async function() {
            context.messages.in.content = { teamId: TEAM, channelId: CHANNEL, content: 'Hi', replyToMessageId: '17', subject: 'ignored' };
            context.httpRequest.resolves({ data: { id: '18' } });

            await load('SendChannelMessage').receive(context);

            assert.strictEqual(request().url, `${BASE}/teams/${TEAM}/channels/${enc(CHANNEL)}/messages/17/replies`);
            assert.deepStrictEqual(request().data, { body: { contentType: 'text', content: 'Hi' } });
        });

        it('SendChannelMessage cancels without a team, a channel or content', async function() {
            for (const [content, message] of [
                [{ channelId: CHANNEL, content: 'x' }, 'Team is required!'],
                [{ teamId: TEAM, content: 'x' }, 'Channel is required!'],
                [{ teamId: TEAM, channelId: CHANNEL }, 'Content is required!']
            ]) {
                context.messages.in.content = content;
                await assert.rejects(load('SendChannelMessage').receive(context), { name: 'CancelError', message });
            }
            assert.strictEqual(context.httpRequest.callCount, 0);
        });

        it('SendChatMessage creates a one-on-one chat with the caller as a member', async function() {
            context.messages.in.content = { recipients: 'adele@contoso.com', content: 'Hi', topic: 'ignored' };
            context.httpRequest.onCall(0).resolves({ data: { id: ME } });
            context.httpRequest.onCall(1).resolves({ data: { id: CHAT } });
            context.httpRequest.onCall(2).resolves({ data: { id: '9' } });

            await load('SendChatMessage').receive(context);

            const chat = request(1).data;
            assert.strictEqual(chat.chatType, 'oneOnOne');
            assert.strictEqual(chat.topic, undefined);
            assert.deepStrictEqual(chat.members.map(member => member['user@odata.bind']), [
                `${BASE}/users('${ME}')`,
                `${BASE}/users('adele@contoso.com')`
            ]);
            assert.strictEqual(request(2).url, `${BASE}/chats/${enc(CHAT)}/messages`);
            assert.deepStrictEqual(context.sendJson.lastCall.args, [{ id: '9', chatId: CHAT }, 'out']);
        });

        it('SendChatMessage creates a group chat with a topic for several recipients', async function() {
            context.messages.in.content = { recipients: 'a@contoso.com; b@contoso.com', topic: 'Falcon', content: 'Hi' };
            context.httpRequest.onCall(0).resolves({ data: { id: ME } });
            context.httpRequest.onCall(1).resolves({ data: { id: CHAT } });
            context.httpRequest.onCall(2).resolves({ data: { id: '9', chatId: CHAT } });

            await load('SendChatMessage').receive(context);

            assert.strictEqual(request(1).data.chatType, 'group');
            assert.strictEqual(request(1).data.topic, 'Falcon');
            assert.strictEqual(request(1).data.members.length, 3);
        });

        it('SendChatMessage posts to a picked chat directly and needs a chat or recipients', async function() {
            context.messages.in.content = { chatId: CHAT, content: 'Hi' };
            context.httpRequest.resolves({ data: { id: '9', chatId: CHAT } });
            await load('SendChatMessage').receive(context);
            assert.strictEqual(context.httpRequest.callCount, 1);

            context.messages.in.content = { content: 'Hi' };
            await assert.rejects(load('SendChatMessage').receive(context), { name: 'CancelError' });
        });

        it('AddReaction and RemoveReaction address a channel reply and a chat message', async function() {
            context.httpRequest.resolves({ data: '' });
            context.messages.in.content = { location: 'channel', teamId: TEAM, channelId: CHANNEL, messageId: '18',
                parentMessageId: '17', reactionType: '👍' };
            await load('AddReaction').receive(context);
            assert.strictEqual(request(0).url,
                `${BASE}/teams/${TEAM}/channels/${enc(CHANNEL)}/messages/17/replies/18/setReaction`);
            assert.deepStrictEqual(request(0).data, { reactionType: '👍' });

            context.messages.in.content = { location: 'chat', chatId: CHAT, messageId: '5', reactionType: '👍' };
            await load('RemoveReaction').receive(context);
            assert.strictEqual(request(1).url, `${BASE}/chats/${enc(CHAT)}/messages/5/unsetReaction`);
            assert.deepStrictEqual(context.sendJson.lastCall.args, [{}, 'out']);

            context.messages.in.content = { location: 'chat', messageId: '5', reactionType: '👍' };
            await assert.rejects(load('AddReaction').receive(context), { message: 'Chat is required!' });
        });

        it('UpdateMessage patches the body and returns {}', async function() {
            context.messages.in.content = { location: 'chat', chatId: CHAT, messageId: '5', content: 'Edited' };
            context.httpRequest.resolves({ data: '' });

            await load('UpdateMessage').receive(context);

            assert.strictEqual(request().method, 'PATCH');
            assert.deepStrictEqual(request().data, { body: { contentType: 'text', content: 'Edited' } });
            assert.deepStrictEqual(context.sendJson.lastCall.args, [{}, 'out']);
        });

        it('DeleteMessage soft-deletes a chat message through /users/{me}', async function() {
            context.messages.in.content = { location: 'chat', chatId: CHAT, messageId: '5' };
            context.httpRequest.onCall(0).resolves({ data: { id: ME } });
            context.httpRequest.onCall(1).resolves({ data: '' });

            await load('DeleteMessage').receive(context);

            assert.strictEqual(request(1).method, 'POST');
            assert.strictEqual(request(1).url, `${BASE}/users/${ME}/chats/${enc(CHAT)}/messages/5/softDelete`);
        });

        it('DeleteMessage soft-deletes a channel message without asking for the user', async function() {
            context.messages.in.content = { location: 'channel', teamId: TEAM, channelId: CHANNEL, messageId: '17' };
            context.httpRequest.resolves({ data: '' });

            await load('DeleteMessage').receive(context);

            assert.strictEqual(context.httpRequest.callCount, 1);
            assert.strictEqual(request().url, `${BASE}/teams/${TEAM}/channels/${enc(CHANNEL)}/messages/17/softDelete`);
        });

        it('GetMessage reads a channel message', async function() {
            context.messages.in.content = { location: 'channel', teamId: TEAM, channelId: CHANNEL, messageId: '17' };
            context.httpRequest.resolves({ data: { id: '17', reactions: [] } });

            await load('GetMessage').receive(context);

            assert.strictEqual(request().method, 'GET');
            assert.deepStrictEqual(context.sendJson.lastCall.args, [{ id: '17', reactions: [] }, 'out']);
        });

        it('CreateChannel makes the caller the owner of a private channel', async function() {
            context.messages.in.content = { teamId: TEAM, displayName: 'Secret', membershipType: 'private' };
            context.httpRequest.onCall(0).resolves({ data: { id: ME } });
            context.httpRequest.onCall(1).resolves({ data: { id: CHANNEL, displayName: 'Secret' } });

            await load('CreateChannel').receive(context);

            const body = request(1).data;
            assert.strictEqual(body.membershipType, 'private');
            assert.deepStrictEqual(body.members[0].roles, ['owner']);
            assert.strictEqual(body.members[0]['user@odata.bind'], `${BASE}/users('${ME}')`);
        });

        it('CreateChannel creates a standard channel with one request', async function() {
            context.messages.in.content = { teamId: TEAM, displayName: 'Open' };
            context.httpRequest.resolves({ data: { id: CHANNEL } });

            await load('CreateChannel').receive(context);

            assert.strictEqual(context.httpRequest.callCount, 1);
            assert.deepStrictEqual(request().data, { displayName: 'Open', membershipType: 'standard' });
        });
    });

    describe('MakeApiCall', function() {

        it('sends relative paths to Graph with the headers set in the Designer', async function() {
            context.messages.in.content = { url: '/me/joinedTeams', method: 'GET', headers: '{"ConsistencyLevel":"eventual"}',
                parameters: '{"$top":"5"}' };
            context.httpRequest.resolves({ status: 200, headers: {}, data: { value: [] } });

            await load('MakeApiCall').receive(context);

            assert.strictEqual(request().url, `${BASE}/me/joinedTeams`);
            assert.strictEqual(request().headers.ConsistencyLevel, 'eventual');
            assert.deepStrictEqual(request().params, { $top: '5' });
        });

        it('refuses a URL on another host, so the token is not sent there', async function() {
            for (const url of ['https://evil.example.com/x', '//evil.example.com/x', 'https://user:pw@graph.microsoft.com/v1.0/me']) {
                context.messages.in.content = { url, method: 'GET' };
                await assert.rejects(load('MakeApiCall').receive(context), { name: 'CancelError' }, url);
            }
            assert.strictEqual(context.httpRequest.callCount, 0);
        });

        it('wraps a failed request with the Graph error', async function() {
            context.messages.in.content = { url: '/teams/x', method: 'GET' };
            context.httpRequest.rejects(graphFailure(404));
            await assert.rejects(load('MakeApiCall').receive(context), /Microsoft Graph error Err404: Graph says no/);
        });
    });

    describe('output schemas', function() {

        const staticSchema = (name) => {
            const component = JSON.parse(fs.readFileSync(path.join(TEAMS, name, 'component.json'), 'utf8'));
            return component.outPorts.find(port => port.name === 'out').schema;
        };

        it('static output ports declare the shared item schemas', function() {
            for (const name of ['SendChannelMessage', 'SendChatMessage', 'GetMessage', 'NewChatMessage', 'NewChannelMessage']) {
                assert.deepStrictEqual(staticSchema(name), SCHEMAS.chatMessage, name);
            }
            assert.deepStrictEqual(staticSchema('CreateChannel'), SCHEMAS.channel);
            assert.deepStrictEqual(staticSchema('NewTeamMember'), SCHEMAS.member);
        });

        it('every component asks for its quota', function() {
            for (const name of fs.readdirSync(TEAMS)) {
                const file = path.join(TEAMS, name, 'component.json');
                if (!fs.existsSync(file)) continue;
                const component = JSON.parse(fs.readFileSync(file, 'utf8'));
                assert.strictEqual(component.quota?.manager, 'appmixer:microsoft:teams', name);
                assert.match(component.icon, /^data:image\/svg\+xml;base64,/, name);
            }
        });
    });
});
