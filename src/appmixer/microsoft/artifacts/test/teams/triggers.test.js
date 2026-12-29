'use strict';

const assert = require('assert');
const path = require('path');
const testUtils = require('../../../../../../test/utils.js');

const TEAMS = path.join(__dirname, '../../../teams');
const load = (name) => require(path.join(TEAMS, name, `${name}.js`));
const subscriptions = require(path.join(TEAMS, 'subscriptions.js'));

const BASE = 'https://graph.microsoft.com/v1.0';
const CHANNEL = '19:4a95f7d8db4c4e7fae857bcebe0623e6@thread.tacv2';
const CHAT = '19:2da4c29f6d7041eca70b638b43d45437@thread.v2';
const TEAM = 'fbe2bf47-16c8-47cf-b4a5-4b9b187c508b';
const ME = '8ea0e38b-efb3-4757-924a-5f94061cf8c2';
const OTHER = '11111111-2222-3333-4444-555555555555';
const SECRET = 'a'.repeat(64);
const enc = encodeURIComponent;

const notFound = () => {
    const error = new Error('Request failed with status code 404');
    error.response = { status: 404, headers: {}, data: { error: { code: 'NotFound', message: 'gone' } } };
    return error;
};

const message = (id, userId, extra = {}) => ({ id, messageType: 'message', from: { user: { id: userId } }, body: {}, ...extra });

describe('microsoft.teams triggers', function() {

    let context;

    beforeEach(function() {
        context = testUtils.createMockContext();
        context.auth = { accessToken: 'token-1' };
        context.properties = {};
        context.componentId = 'component-' + Math.random();
    });

    const request = (n = 0) => context.httpRequest.getCall(n).args[0];
    const webhook = (value, query = {}) => {
        context.messages = { webhook: { content: { data: { value }, query, headers: {} } } };
    };

    describe('subscriptions', function() {

        it('subscribes with a lifecycle URL and a random secret, and renews before expiry', async function() {
            context.httpRequest.resolves({ data: { id: 'sub-1' } });

            await subscriptions.start(context, { resource: '/chats/x/messages' });

            const body = request().data;
            assert.strictEqual(body.notificationUrl, context.getWebhookUrl());
            assert.strictEqual(body.lifecycleNotificationUrl, context.getWebhookUrl());
            assert.match(body.clientState, /^[0-9a-f]{64}$/);
            assert.strictEqual(await context.stateGet('clientState'), body.clientState);
            assert.strictEqual(await context.stateGet('subscriptionId'), 'sub-1');

            const expiry = new Date(body.expirationDateTime).getTime();
            assert.ok(expiry - Date.now() <= 4320 * 60 * 1000, 'within the Graph maximum');
            const renewIn = context.setTimeout.firstCall.args[1];
            assert.ok(Date.now() + renewIn < expiry - 4 * 60 * 1000, 'renewal fires before the expiry');
        });

        it('answers the validation handshake as plain text', async function() {
            webhook([], { validationToken: 'token-abc' });
            await subscriptions.handleWebhook(context, async () => assert.fail('no notification'));
            assert.deepStrictEqual(context.response.firstCall.args, ['token-abc', 200, { 'Content-Type': 'text/plain' }]);
        });

        it('refuses a call without the secret and emits nothing', async function() {
            await context.stateSet('clientState', SECRET);
            for (const value of [
                [{ clientState: 'b'.repeat(64), resource: 'x' }],
                [{ resource: 'x' }],
                [{ clientState: SECRET, resource: 'x' }, { clientState: 'forged', resource: 'y' }],
                []
            ]) {
                context.response.resetHistory();
                webhook(value);
                await subscriptions.handleWebhook(context, async () => assert.fail('nothing may be emitted'));
                assert.deepStrictEqual(context.response.firstCall.args, [{ error: 'Forbidden' }, 403]);
            }
        });

        it('fails closed when the state holds no secret', async function() {
            webhook([{ clientState: undefined, resource: 'x' }]);
            await subscriptions.handleWebhook(context, async () => assert.fail('nothing may be emitted'));
            assert.strictEqual(context.response.firstCall.args[1], 403);
        });

        it('passes each authentic notification once', async function() {
            await context.stateSet('clientState', SECRET);
            const seen = [];
            webhook([{ clientState: SECRET, resource: 'a' }, { clientState: SECRET, resource: 'b' }]);
            await subscriptions.handleWebhook(context, async (n) => seen.push(n.resource));
            // Graph retries a notification it did not get an answer for in time.
            webhook([{ clientState: SECRET, resource: 'a' }]);
            await subscriptions.handleWebhook(context, async (n) => seen.push(n.resource));

            assert.deepStrictEqual(seen, ['a', 'b']);
            assert.deepStrictEqual(context.response.lastCall.args, ['', 202]);
        });

        it('reauthorizes on reauthorizationRequired', async function() {
            await context.stateSet('clientState', SECRET);
            await context.stateSet('subscriptionId', 'sub-1');
            context.httpRequest.resolves({ data: '' });
            webhook([{ clientState: SECRET, lifecycleEvent: 'reauthorizationRequired' }]);

            await subscriptions.handleWebhook(context, async () => assert.fail('not a change'));

            assert.strictEqual(request().url, `${BASE}/subscriptions/sub-1/reauthorize`);
            assert.strictEqual(context.setTimeout.callCount, 0);
        });

        it('schedules a rebuild on subscriptionRemoved instead of subscribing while Graph waits', async function() {
            await context.stateSet('clientState', SECRET);
            webhook([{ clientState: SECRET, lifecycleEvent: 'subscriptionRemoved' }]);

            await subscriptions.handleWebhook(context, async () => assert.fail('not a change'));

            assert.strictEqual(context.httpRequest.callCount, 0);
            assert.deepStrictEqual(context.setTimeout.firstCall.args, [{ rebuild: true }, 60 * 1000]);
        });

        it('only logs a missed event', async function() {
            await context.stateSet('clientState', SECRET);
            webhook([{ clientState: SECRET, lifecycleEvent: 'missed' }]);
            await subscriptions.handleWebhook(context, async () => assert.fail('not a change'));
            assert.strictEqual(context.httpRequest.callCount, 0);
            assert.ok(context.log.called);
        });

        it('renews and re-arms, and rebuilds a subscription Graph no longer knows', async function() {
            await context.stateSet('subscriptionId', 'sub-1');
            await context.stateSet('resource', '/chats/x/messages');
            context.messages = { timeout: { content: { renew: true } } };
            context.httpRequest.onCall(0).rejects(notFound());
            context.httpRequest.onCall(1).resolves({ data: { id: 'sub-2' } });

            await subscriptions.onTimeout(context);

            assert.strictEqual(request(0).method, 'PATCH');
            assert.strictEqual(request(1).url, `${BASE}/subscriptions`);
            assert.strictEqual(request(1).data.resource, '/chats/x/messages');
            assert.strictEqual(await context.stateGet('subscriptionId'), 'sub-2');
            assert.strictEqual(context.setTimeout.callCount, 1, 're-armed once');
        });

        it('a rebuild timeout does not start a second renewal chain', async function() {
            await context.stateSet('subscriptionId', 'sub-1');
            await context.stateSet('resource', '/chats/x/messages');
            context.messages = { timeout: { content: { rebuild: true } } };
            context.httpRequest.onCall(0).rejects(notFound());
            context.httpRequest.onCall(1).resolves({ data: { id: 'sub-2' } });

            await subscriptions.onTimeout(context);

            assert.strictEqual(context.httpRequest.callCount, 2);
            assert.strictEqual(context.setTimeout.callCount, 0);
        });

        it('stop deletes the subscription and ignores a 404', async function() {
            await context.stateSet('subscriptionId', 'sub-1');
            context.httpRequest.rejects(notFound());
            await subscriptions.stop(context);
            assert.strictEqual(request().method, 'DELETE');
            assert.strictEqual(await context.stateGet('subscriptionId'), undefined);
        });

        it('reads IDs from a notification resource and refuses anything else', function() {
            assert.deepStrictEqual(
                subscriptions.parseResource(`chats('${CHAT}')/messages('17')`, ['chats', 'messages']),
                [CHAT, '17']
            );
            assert.deepStrictEqual(
                subscriptions.parseResource(`teams('${TEAM}')/channels('${CHANNEL}')/messages('17')/replies('18')`,
                    ['teams', 'channels', 'messages', 'replies']),
                [TEAM, CHANNEL, '17', '18']
            );
            assert.strictEqual(subscriptions.parseResource('users(\'x\')/messages(\'1\')', ['chats', 'messages']), null);
            assert.strictEqual(subscriptions.parseResource(undefined, ['chats', 'messages']), null);
        });
    });

    describe('NewChatMessage', function() {

        it('watches every chat of the user without a chat, and one chat with it', async function() {
            context.httpRequest.onCall(0).resolves({ data: { id: ME } });
            context.httpRequest.onCall(1).resolves({ data: { id: 'sub-1' } });
            await load('NewChatMessage').start(context);
            assert.strictEqual(request(1).data.resource, `/users/${ME}/chats/getAllMessages`);

            context = testUtils.createMockContext({ auth: { accessToken: 't' }, properties: { chatId: CHAT } });
            context.httpRequest.onCall(0).resolves({ data: { id: ME } });
            context.httpRequest.onCall(1).resolves({ data: { id: 'sub-1' } });
            await load('NewChatMessage').start(context);
            assert.strictEqual(request(1).data.resource, `/chats/${CHAT}/messages`);
        });

        it('emits a message from someone else and skips its own messages and system events', async function() {
            context.properties = { ignoreOwnMessages: true };
            await context.stateSet('clientState', SECRET);
            await context.stateSet('meId', ME);
            context.httpRequest.onCall(0).resolves({ data: message('1', OTHER, { chatId: CHAT }) });
            context.httpRequest.onCall(1).resolves({ data: message('2', ME) });
            context.httpRequest.onCall(2).resolves({ data: { id: '3', messageType: 'systemEventMessage' } });
            context.httpRequest.onCall(3).rejects(notFound());
            webhook(['1', '2', '3', '4'].map(id => ({ clientState: SECRET, resource: `chats('${CHAT}')/messages('${id}')` })));

            await load('NewChatMessage').receive(context);

            assert.strictEqual(request(0).url, `${BASE}/chats/${enc(CHAT)}/messages/1`);
            assert.strictEqual(context.sendJson.callCount, 1);
            assert.strictEqual(context.sendJson.firstCall.args[0].id, '1');
            assert.deepStrictEqual(context.response.lastCall.args, ['', 202]);
        });

        it('test() emits the newest message the trigger would emit, read-only', async function() {
            context.properties = { ignoreOwnMessages: true };
            context.httpRequest.onCall(0).resolves({ data: { id: ME } });
            context.httpRequest.onCall(1).resolves({ data: { value: [{ id: CHAT }] } });
            context.httpRequest.onCall(2).resolves({ data: { value: [message('2', ME), message('1', OTHER)] } });

            await load('NewChatMessage').test(context);

            assert.strictEqual(request(2).params.$orderby, 'createdDateTime desc');
            assert.ok(context.httpRequest.getCalls().every(call => call.args[0].method === 'GET'));
            assert.strictEqual(context.stateSet.callCount, 0);
            assert.deepStrictEqual(context.sendJson.firstCall.args, [message('1', OTHER), 'out']);
        });

        it('test() throws when there is nothing to show', async function() {
            context.httpRequest.onCall(0).resolves({ data: { id: ME } });
            context.httpRequest.onCall(1).resolves({ data: { value: [] } });
            await assert.rejects(load('NewChatMessage').test(context), { name: 'CancelError' });
        });
    });

    describe('NewChannelMessage', function() {

        it('subscribes to the channel', async function() {
            context.properties = { teamId: TEAM, channelId: CHANNEL };
            context.httpRequest.onCall(0).resolves({ data: { id: ME } });
            context.httpRequest.onCall(1).resolves({ data: { id: 'sub-1' } });
            await load('NewChannelMessage').start(context);
            assert.strictEqual(request(1).data.resource, `/teams/${TEAM}/channels/${CHANNEL}/messages`);
        });

        it('skips replies unless asked and fetches a reply under its root', async function() {
            await context.stateSet('clientState', SECRET);
            await context.stateSet('meId', ME);
            const reply = { clientState: SECRET, resource: `teams('${TEAM}')/channels('${CHANNEL}')/messages('17')/replies('18')` };

            context.properties = { teamId: TEAM, channelId: CHANNEL, includeReplies: false };
            webhook([reply]);
            await load('NewChannelMessage').receive(context);
            assert.strictEqual(context.httpRequest.callCount, 0);

            context.properties = { teamId: TEAM, channelId: CHANNEL, includeReplies: true, ignoreOwnMessages: false };
            context.componentId = 'other-component';
            context.httpRequest.resolves({ data: message('18', ME, { replyToId: '17' }) });
            webhook([reply]);
            await load('NewChannelMessage').receive(context);
            assert.strictEqual(request().url, `${BASE}/teams/${TEAM}/channels/${enc(CHANNEL)}/messages/17/replies/18`);
            assert.strictEqual(context.sendJson.firstCall.args[0].id, '18');
        });

        it('test() reads the newest root messages of the channel', async function() {
            context.properties = { teamId: TEAM, channelId: CHANNEL, ignoreOwnMessages: true };
            context.httpRequest.onCall(0).resolves({ data: { id: ME } });
            context.httpRequest.onCall(1).resolves({ data: { value: [message('2', ME), message('1', OTHER)] } });

            await load('NewChannelMessage').test(context);

            assert.strictEqual(context.sendJson.firstCall.args[0].id, '1');
            assert.strictEqual(context.stateSet.callCount, 0);
        });

        it('start() refuses an ID that would change the subscription resource', async function() {
            context.properties = { teamId: TEAM, channelId: 'x/../../users' };
            await assert.rejects(load('NewChannelMessage').start(context), { name: 'CancelError' });
            assert.strictEqual(context.httpRequest.callCount, 0);
        });
    });

    describe('NewTeamMember', function() {

        it('subscribes to the team members and emits a new member', async function() {
            context.properties = { teamId: TEAM };
            context.httpRequest.resolves({ data: { id: 'sub-1' } });
            await load('NewTeamMember').start(context);
            assert.strictEqual(request().data.resource, `/teams/${TEAM}/members`);

            context.httpRequest.resetHistory();
            context.httpRequest.resolves({ data: { id: 'm-1', displayName: 'Robin Kline' } });
            webhook([{ clientState: await context.stateGet('clientState'), resource: `teams('${TEAM}')/members('m-1')` }]);
            await load('NewTeamMember').receive(context);

            assert.strictEqual(request().url, `${BASE}/teams/${TEAM}/members/m-1`);
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{ id: 'm-1', displayName: 'Robin Kline' }, 'out']);
        });

        it('test() emits one member', async function() {
            context.properties = { teamId: TEAM };
            context.httpRequest.resolves({ data: { value: [{ id: 'm-1' }] } });
            await load('NewTeamMember').test(context);
            assert.deepStrictEqual(request().params, { $top: 1 });
            assert.deepStrictEqual(context.sendJson.firstCall.args, [{ id: 'm-1' }, 'out']);
        });
    });
});
