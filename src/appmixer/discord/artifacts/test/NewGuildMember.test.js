'use strict';

const assert = require('assert');

const NewGuildMember = require('../../core/NewGuildMember/NewGuildMember');

// In-memory guild: GET /guilds/{id}/members sorted by user ID with an after cursor.
function createContext(members) {

    const context = {
        properties: {},
        state: {},
        config: { botToken: 'bot-token' },
        auth: { profileInfo: { guildId: '999' } },
        sent: [],
        pages: 0,
        nextResponse: null,
        CancelError: class CancelError extends Error {},
        httpRequest: async ({ params }) => {
            context.pages++;
            if (context.nextResponse) {
                const data = context.nextResponse;
                context.nextResponse = null;
                return { data };
            }
            const sorted = members.slice().sort((a, b) => Number(BigInt(a.user.id) - BigInt(b.user.id)));
            const after = params.after ? BigInt(params.after) : -1n;
            return { data: sorted.filter(m => BigInt(m.user.id) > after).slice(0, params.limit) };
        },
        sendJson: async (data) => {
            context.sent.push(data.user.id);
        },
        saveState: async (state) => {
            context.state = state;
        }
    };
    return context;
}

const member = (id, minute) => ({
    user: { id: String(id), username: 'user' + id },
    roles: [],
    joined_at: new Date(Date.UTC(2026, 11, 1) + minute * 60000).toISOString()
});

describe('discord NewGuildMember', () => {

    it('baselines on the first tick and emits a member who joins later', async () => {

        const members = [member(500, 1), member(600, 2)];
        const context = createContext(members);
        await NewGuildMember.tick(context);
        assert.deepStrictEqual(context.sent, []);

        // An old account (low user ID) joins: it sorts first, but it is new.
        members.push(member(100, 10));
        await NewGuildMember.tick(context);
        await NewGuildMember.tick(context);

        assert.deepStrictEqual(context.sent, ['100']);
    });

    it('emits members who joined at the same time over two ticks once each', async () => {

        const members = [member(500, 1)];
        const context = createContext(members);
        await NewGuildMember.tick(context);

        members.push(member(700, 5));
        await NewGuildMember.tick(context);
        members.push(member(800, 5));
        await NewGuildMember.tick(context);
        await NewGuildMember.tick(context);

        assert.deepStrictEqual(context.sent, ['700', '800']);
    });

    it('does not fire when a member leaves, and keeps the state on an empty answer', async () => {

        const members = [member(500, 1), member(600, 2)];
        const context = createContext(members);
        await NewGuildMember.tick(context);
        const state = context.state;

        members.pop();
        await NewGuildMember.tick(context);
        context.nextResponse = [];
        await NewGuildMember.tick(context);
        assert.deepStrictEqual(context.state, state);

        members.push(member(900, 30));
        await NewGuildMember.tick(context);
        assert.deepStrictEqual(context.sent, ['900']);
    });

    it('pages through members with the after cursor, at most 10 pages', async () => {

        const members = Array.from({ length: 12000 }, (v, i) => member(1000 + i, 1));
        const context = createContext(members);
        await NewGuildMember.tick(context);

        assert.strictEqual(context.pages, 10);
    });

    it('test() emits the member who joined last and writes no state', async () => {

        const context = createContext([member(500, 3), member(600, 1)]);
        await NewGuildMember.test(context);

        assert.deepStrictEqual(context.sent, ['500']);
        assert.deepStrictEqual(context.state, {});
    });
});
