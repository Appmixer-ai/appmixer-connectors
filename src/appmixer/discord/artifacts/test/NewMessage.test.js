'use strict';

const assert = require('assert');

const lib = require('../../lib');
const NewMessage = require('../../core/NewMessage/NewMessage');

// In-memory channel: GET /channels/{id}/messages with after/limit, newest first like Discord.
function createContext(messages, properties = {}) {

    const context = {
        properties: { channelId: '111', ...properties },
        state: {},
        config: { botToken: 'bot-token' },
        auth: { profileInfo: { guildId: '999' } },
        sent: [],
        requests: [],
        CancelError: class CancelError extends Error {},
        httpRequest: async ({ url, params }) => {
            context.requests.push({ url, params });
            let result = messages.slice().sort((a, b) => lib.compareSnowflakes(a.id, b.id));
            if (params.after) {
                // the messages right after the cursor
                result = result.filter(m => lib.compareSnowflakes(m.id, params.after) > 0).slice(0, params.limit);
            } else {
                result = result.slice(-params.limit);
            }
            return { data: result.reverse() };
        },
        sendJson: async (data) => {
            context.sent.push(data.id);
        },
        saveState: async (state) => {
            context.state = state;
        }
    };
    return context;
}

const message = (time, n, bot = false) => ({
    id: (BigInt(lib.snowflakeFromTime(time)) + BigInt(n)).toString(),
    author: { id: '5', username: 'u', bot },
    content: 'm' + n
});

describe('discord NewMessage', () => {

    const t0 = Date.UTC(2026, 11, 1);

    it('does not emit messages posted before start, emits new ones once, oldest first', async () => {

        const messages = [message(t0, 1), message(t0, 2)];
        const context = createContext(messages);
        context.state = { after: lib.snowflakeFromTime(t0 + 1000) };

        await NewMessage.tick(context);
        assert.deepStrictEqual(context.sent, []);

        const a = message(t0 + 5000, 3);
        const b = message(t0 + 6000, 4);
        messages.push(b, a);
        await NewMessage.tick(context);
        await NewMessage.tick(context);

        assert.deepStrictEqual(context.sent, [a.id, b.id]);
    });

    it('reads every message when more than one page arrives between ticks', async () => {

        const messages = [];
        const context = createContext(messages);
        context.state = { after: lib.snowflakeFromTime(t0) };
        for (let i = 1; i <= 250; i++) messages.push(message(t0 + i * 1000, i));

        await NewMessage.tick(context);

        assert.strictEqual(context.sent.length, 250);
        assert.deepStrictEqual(context.sent, messages.map(m => m.id));
        assert.strictEqual(context.state.after, messages[249].id);
    });

    it('keeps the cursor when the channel answers with no messages', async () => {

        const context = createContext([]);
        const cursor = lib.snowflakeFromTime(t0);
        context.state = { after: cursor };
        await NewMessage.tick(context);

        assert.strictEqual(context.state.after, cursor);
        assert.deepStrictEqual(context.sent, []);
    });

    it('skips bot messages when Ignore Bot Messages is on', async () => {

        const human = message(t0 + 2000, 2);
        const context = createContext([message(t0 + 1000, 1, true), human], { ignoreBots: true });
        context.state = { after: lib.snowflakeFromTime(t0) };
        await NewMessage.tick(context);

        assert.deepStrictEqual(context.sent, [human.id]);
    });

    it('start() takes the newest message as the cursor, or now in an empty channel', async () => {

        const context = createContext([message(t0, 1), message(t0 + 1000, 2)]);
        await NewMessage.start(context);
        assert.strictEqual(context.state.after, message(t0 + 1000, 2).id);

        const empty = createContext([]);
        await NewMessage.start(empty);
        assert.ok(lib.compareSnowflakes(empty.state.after, lib.snowflakeFromTime(Date.UTC(2026, 0, 1))) > 0);
    });

    it('test() emits the newest message and writes no state', async () => {

        const testContext = createContext([message(t0, 1), message(t0 + 1000, 2)]);
        await NewMessage.test(testContext);
        assert.deepStrictEqual(testContext.sent, [message(t0 + 1000, 2).id]);
        assert.deepStrictEqual(testContext.state, {});
    });
});
