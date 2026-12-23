'use strict';

const assert = require('assert');

const lib = require('../../lib');
const SendMessage = require('../../core/SendMessage/SendMessage');
const SendDirectMessage = require('../../core/SendDirectMessage/SendDirectMessage');
const FindMessages = require('../../core/FindMessages/FindMessages');
const BanGuildMember = require('../../core/BanGuildMember/BanGuildMember');
const CreateGuildEvent = require('../../core/CreateGuildEvent/CreateGuildEvent');
const UpdateGuildEvent = require('../../core/UpdateGuildEvent/UpdateGuildEvent');

class CancelError extends Error {}

function createContext(input, responses = []) {

    const context = {
        messages: { in: { content: input } },
        properties: {},
        config: { botToken: 'bot-token' },
        auth: { profileInfo: { guildId: '999' } },
        requests: [],
        sent: [],
        CancelError,
        httpRequest: async (options) => {
            context.requests.push(options);
            return { data: responses.length ? responses.shift() : {} };
        },
        sendJson: async (data, port) => {
            context.sent.push({ data, port });
        }
    };
    return context;
}

describe('discord lib', () => {

    it('parseEmbeds accepts a JSON array, a JSON object and nothing', () => {

        const context = { CancelError };
        assert.deepStrictEqual(lib.parseEmbeds(context, '[{"title":"a"}]'), [{ title: 'a' }]);
        assert.deepStrictEqual(lib.parseEmbeds(context, '{"title":"a"}'), [{ title: 'a' }]);
        assert.strictEqual(lib.parseEmbeds(context, ''), undefined);
        assert.strictEqual(lib.parseEmbeds(context, '[]'), undefined);
        assert.throws(() => lib.parseEmbeds(context, 'not json'), CancelError);
        assert.throws(() => lib.parseEmbeds(context, '["text"]'), CancelError);
    });

    it('snowflakeFromTime round-trips the Discord epoch', () => {

        const snowflake = lib.snowflakeFromTime(Date.UTC(2026, 0, 1));
        const ms = Number(BigInt(snowflake) >> 22n) + 1420070400000;
        assert.strictEqual(ms, Date.UTC(2026, 0, 1));
    });
});

describe('discord SendMessage', () => {

    it('sends embeds without content', async () => {

        const context = createContext({ channelId: '111', embeds: '[{"title":"Release"}]' }, [{ id: '1' }]);
        await SendMessage.receive(context);

        assert.strictEqual(context.requests[0].url, 'https://discord.com/api/v10/channels/111/messages');
        assert.deepStrictEqual(context.requests[0].data, { content: undefined, embeds: [{ title: 'Release' }] });
        assert.strictEqual(context.requests[0].headers.Authorization, 'Bot bot-token');
    });

    it('still sends plain content to a thread', async () => {

        const context = createContext({ threadId: '222', content: 'hi' }, [{ id: '1' }]);
        await SendMessage.receive(context);

        assert.strictEqual(context.requests[0].url, 'https://discord.com/api/v10/channels/222/messages');
        assert.deepStrictEqual(context.requests[0].data, { content: 'hi', embeds: undefined });
    });

    it('needs content or embeds', async () => {

        await assert.rejects(SendMessage.receive(createContext({ channelId: '111' })), CancelError);
    });
});

describe('discord SendDirectMessage', () => {

    it('opens the DM channel, then posts to it', async () => {

        const context = createContext({ userId: '42', content: 'Welcome!' }, [{ id: '777' }, { id: '1', content: 'Welcome!' }]);
        await SendDirectMessage.receive(context);

        assert.strictEqual(context.requests[0].url, 'https://discord.com/api/v10/users/@me/channels');
        assert.deepStrictEqual(context.requests[0].data, { recipient_id: '42' });
        assert.strictEqual(context.requests[1].url, 'https://discord.com/api/v10/channels/777/messages');
        assert.deepStrictEqual(context.sent[0], { data: { id: '1', content: 'Welcome!' }, port: 'out' });
    });
});

describe('discord FindMessages', () => {

    it('reads one page of 100 and rejects two cursors', async () => {

        const context = createContext({ channelId: '111', before: '5', outputType: 'array' }, [[{ id: '4' }]]);
        await FindMessages.receive(context);
        assert.deepStrictEqual(context.requests[0].params, { before: '5', after: undefined, around: undefined, limit: 100 });
        assert.deepStrictEqual(context.sent[0], { data: { result: [{ id: '4' }], count: 1 }, port: 'out' });

        await assert.rejects(FindMessages.receive(createContext({ channelId: '111', before: '5', after: '1' })), CancelError);
    });

    it('sends to notFound when the channel has no messages', async () => {

        const context = createContext({ channelId: '111', outputType: 'first' }, [[]]);
        await FindMessages.receive(context);
        assert.deepStrictEqual(context.sent[0], { data: {}, port: 'notFound' });
    });
});

describe('discord BanGuildMember', () => {

    it('bans with delete_message_seconds and an encoded audit-log reason', async () => {

        const context = createContext({ userId: '42', deleteMessageSeconds: 3600, reason: 'Spam links' });
        await BanGuildMember.receive(context);

        assert.strictEqual(context.requests[0].method, 'PUT');
        assert.strictEqual(context.requests[0].url, 'https://discord.com/api/v10/guilds/999/bans/42');
        assert.deepStrictEqual(context.requests[0].data, { delete_message_seconds: 3600 });
        assert.strictEqual(context.requests[0].headers['X-Audit-Log-Reason'], 'Spam%20links');
        assert.deepStrictEqual(context.sent[0].data, { userId: '42' });
    });

    it('rejects delete_message_seconds above 7 days', async () => {

        await assert.rejects(BanGuildMember.receive(createContext({ userId: '42', deleteMessageSeconds: 604801 })), CancelError);
    });
});

describe('discord guild events', () => {

    it('creates an external event with location and GUILD_ONLY privacy', async () => {

        const context = createContext({
            name: 'Q&A', entityType: '3', location: 'https://example.com',
            scheduledStartTime: '2027-01-15T17:00:00Z', scheduledEndTime: '2027-01-15T18:00:00Z'
        }, [{ id: '1' }]);
        await CreateGuildEvent.receive(context);

        assert.deepStrictEqual(context.requests[0].data, {
            name: 'Q&A', privacy_level: 2, entity_type: 3,
            scheduled_start_time: '2027-01-15T17:00:00Z', scheduled_end_time: '2027-01-15T18:00:00Z',
            description: undefined, entity_metadata: { location: 'https://example.com' }
        });
    });

    it('needs a channel for a voice event and a location for an external one', async () => {

        await assert.rejects(CreateGuildEvent.receive(createContext({
            name: 'a', entityType: '2', scheduledStartTime: '2027-01-15T17:00:00Z'
        })), CancelError);
        await assert.rejects(CreateGuildEvent.receive(createContext({
            name: 'a', entityType: '3', scheduledStartTime: '2027-01-15T17:00:00Z', scheduledEndTime: '2027-01-15T18:00:00Z'
        })), CancelError);
    });

    it('updates only the fields given, status as a number, channel_id null when changing to external', async () => {

        const context = createContext({ guildScheduledEventId: '7', status: '4' }, [{ id: '7' }]);
        await UpdateGuildEvent.receive(context);
        assert.strictEqual(context.requests[0].method, 'PATCH');
        assert.deepStrictEqual(context.requests[0].data, { status: 4 });

        const external = createContext({
            guildScheduledEventId: '7', entityType: '3', location: 'Online', scheduledEndTime: '2027-01-15T18:00:00Z'
        }, [{ id: '7' }]);
        await UpdateGuildEvent.receive(external);
        assert.deepStrictEqual(external.requests[0].data, {
            entity_type: 3, channel_id: null, entity_metadata: { location: 'Online' }, scheduled_end_time: '2027-01-15T18:00:00Z'
        });
    });
});
