'use strict';

const assert = require('assert');

const lib = require('../../lib');
const NewTicket = require('../../tickets/NewTicket/NewTicket');
const UpdatedTicket = require('../../tickets/UpdatedTicket/UpdatedTicket');
const DeletedTicket = require('../../tickets/DeletedTicket/DeletedTicket');
const NewConversation = require('../../tickets/NewConversation/NewConversation');

const ORIGIN = 'https://acme.freshdesk.com';

// Ticket created/updated at second `n` after a fixed base time, with id `n`.
const at = (n) => new Date(Date.UTC(2026, 0, 1, 12, 0, 0) + n * 1000).toISOString().replace('.000Z', 'Z');
const ticket = (n, extra = {}) => ({ id: n, subject: `T${n}`, created_at: at(n), updated_at: at(n), ...extra });

/**
 * Mock context. `pages` is an array of ticket arrays served for page=1..N of /tickets; `failPage`
 * makes that page throw. `conversations` maps ticket id → conversation list.
 */
function createContext({ pages = [], state = {}, failPage = null, lockFails = false, extendFails = false,
    conversations = {} } = {}) {

    const calls = { requests: [], saved: [], sent: [], logs: [], extend: 0, unlock: 0, lock: [] };
    let current = state;

    const context = {
        auth: { domain: 'acme', apiKey: 'key' },
        componentId: 'component-1',
        properties: {},
        state,
        calls,
        async loadState() {
            return current;
        },
        async saveState(next) {
            current = JSON.parse(JSON.stringify(next));
            calls.saved.push(current);
        },
        async sendJson(data, port) {
            calls.sent.push({ data, port });
        },
        async log(entry) {
            calls.logs.push(entry);
        },
        async lock(name, options) {
            calls.lock.push({ name, options });
            if (lockFails) throw new Error('Lock is held');
            return {
                async extend() {
                    calls.extend++;
                    if (extendFails) throw new Error('lock expired');
                },
                async unlock() {
                    calls.unlock++;
                }
            };
        },
        async httpRequest(options) {
            calls.requests.push(options);
            const url = new URL(options.url);
            const convMatch = url.pathname.match(/^\/api\/v2\/tickets\/(\d+)\/conversations$/);
            if (convMatch) {
                return { data: conversations[convMatch[1]] || [], headers: {} };
            }
            const ticketMatch = url.pathname.match(/^\/api\/v2\/tickets\/(\d+)$/);
            if (ticketMatch) {
                return { data: { id: Number(ticketMatch[1]), full: true }, headers: {} };
            }
            const page = parseInt(url.searchParams.get('page') || '1', 10);
            if (page === failPage) throw new Error('429 Too Many Requests');
            const headers = {};
            if (page < pages.length) {
                url.searchParams.set('page', String(page + 1));
                headers.link = `<${url.toString()}>; rel="next"`;
            }
            return { data: pages[page - 1] || [], headers };
        }
    };
    return context;
}

const pageOf = (options) => parseInt(new URL(options.url).searchParams.get('page') || '1', 10);
const sentIds = (context) => context.calls.sent.map(({ data }) => {
    return data.id || (data.conversation && data.conversation.id);
});

describe('freshdesk ticket triggers: bounded paging under a lock', () => {

    describe('lib', () => {

        it('apiCall sends a request timeout', async () => {
            const context = createContext();
            await lib.apiCall(context, { url: '/tickets' });
            assert.strictEqual(context.calls.requests[0].timeout, lib.HTTP_TIMEOUT);
        });

        it('resumePageUrl steps one page back and only accepts ticket lists of this account', () => {
            const context = createContext();
            assert.strictEqual(
                lib.resumePageUrl(context, `${ORIGIN}/api/v2/tickets?per_page=100&page=5`),
                `${ORIGIN}/api/v2/tickets?per_page=100&page=4`
            );
            assert.strictEqual(
                lib.resumePageUrl(context, `${ORIGIN}/api/v2/tickets?per_page=100&page=1`),
                `${ORIGIN}/api/v2/tickets?per_page=100&page=1`
            );
            assert.strictEqual(lib.resumePageUrl(context, 'https://evil.example.com/api/v2/tickets?page=3'), null);
            assert.strictEqual(lib.resumePageUrl(context, `${ORIGIN}/api/v2/contacts?page=3`), null);
            assert.strictEqual(lib.resumePageUrl(context, 'not a url'), null);
            assert.strictEqual(lib.resumePageUrl(context, undefined), null);
        });
    });

    describe('NewTicket', () => {

        const running = { cursorCreatedAt: at(0), cursorTicketId: 0 };

        it('skips the tick without any request when the previous tick still holds the lock', async () => {
            const context = createContext({ pages: [[ticket(1)]], state: running, lockFails: true });
            await NewTicket.tick(context);
            assert.strictEqual(context.calls.lock[0].options.maxRetryCount, 0);
            assert.strictEqual(context.calls.lock[0].name, 'component-1');
            assert.strictEqual(context.calls.requests.length, 0);
            assert.strictEqual(context.calls.saved.length, 0);
            assert.strictEqual(context.calls.sent.length, 0);
        });

        it('first run saves a baseline without reading pages', async () => {
            const context = createContext({ pages: [[ticket(1)]] });
            await NewTicket.tick(context);
            assert.strictEqual(context.calls.requests.length, 0);
            assert.strictEqual(context.calls.sent.length, 0);
            assert.strictEqual(context.calls.saved.length, 1);
            assert.ok(context.calls.saved[0].cursorCreatedAt);
            assert.strictEqual(context.calls.unlock, 1);
        });

        it('saves the cursor after every page and re-arms the lock before every request', async () => {
            const context = createContext({ pages: [[ticket(1), ticket(2)], [ticket(3)]], state: running });
            await NewTicket.tick(context);
            assert.deepStrictEqual(sentIds(context), [1, 2, 3]);
            assert.strictEqual(context.calls.saved.length, 2);
            assert.strictEqual(context.calls.saved[0].cursorTicketId, 2);
            assert.ok(context.calls.saved[0].resumeUrl.includes('page=2'));
            assert.deepStrictEqual(context.calls.saved[1], { cursorCreatedAt: at(3), cursorTicketId: 3 });
            assert.strictEqual(context.calls.extend, 2);
            assert.strictEqual(context.calls.unlock, 1);
        });

        it('a failing late page keeps the progress of the earlier pages; the next tick does not replay them', async () => {
            const pages = [[ticket(1), ticket(2)], [ticket(3), ticket(4)], [ticket(5)]];
            const context = createContext({ pages, state: running, failPage: 2 });
            await assert.rejects(() => NewTicket.tick(context), /429/);
            assert.deepStrictEqual(sentIds(context), [1, 2]);
            assert.strictEqual(context.calls.unlock, 1);
            const saved = context.calls.saved[context.calls.saved.length - 1];
            assert.strictEqual(saved.cursorTicketId, 2);

            const next = createContext({ pages, state: saved });
            await NewTicket.tick(next);
            // Resumes one page back from the failed page: page 1 is re-read, nothing re-emitted.
            assert.deepStrictEqual(next.calls.requests.map(pageOf), [1, 2, 3]);
            assert.deepStrictEqual(sentIds(next), [3, 4, 5]);
        });

        it('reads at most MAX_PAGES_PER_TICK pages and continues on the next tick', async () => {
            const pages = [];
            for (let i = 0; i < lib.MAX_PAGES_PER_TICK + 2; i++) pages.push([ticket(i + 1)]);
            const context = createContext({ pages, state: running });
            await NewTicket.tick(context);
            assert.strictEqual(context.calls.requests.length, lib.MAX_PAGES_PER_TICK);
            assert.strictEqual(context.calls.sent.length, lib.MAX_PAGES_PER_TICK);
            const saved = context.calls.saved[context.calls.saved.length - 1];
            assert.ok(saved.resumeUrl.includes(`page=${lib.MAX_PAGES_PER_TICK + 1}`));

            const next = createContext({ pages, state: saved });
            await NewTicket.tick(next);
            assert.deepStrictEqual(next.calls.requests.map(pageOf),
                [lib.MAX_PAGES_PER_TICK, lib.MAX_PAGES_PER_TICK + 1, lib.MAX_PAGES_PER_TICK + 2]);
            assert.deepStrictEqual(sentIds(next), [lib.MAX_PAGES_PER_TICK + 1, lib.MAX_PAGES_PER_TICK + 2]);
            assert.strictEqual(next.calls.saved[next.calls.saved.length - 1].resumeUrl, undefined);
        });

        it('stops quietly when the lock can no longer be extended', async () => {
            const context = createContext({ pages: [[ticket(1)]], state: running, extendFails: true });
            await NewTicket.tick(context);
            assert.strictEqual(context.calls.requests.length, 0);
            assert.strictEqual(context.calls.sent.length, 0);
            assert.strictEqual(context.calls.unlock, 1);
            assert.ok(context.calls.logs.some(entry => entry.step === 'tick-stopped'));
        });
    });

    describe('UpdatedTicket', () => {

        it('emits tickets after the cursor and saves progress per page', async () => {
            const state = { cursorUpdatedAt: at(1), cursorTicketId: 1 };
            const context = createContext({ pages: [[ticket(1), ticket(2)], [ticket(3)]], state });
            await UpdatedTicket.tick(context);
            assert.deepStrictEqual(sentIds(context), [2, 3]);
            assert.strictEqual(context.calls.saved.length, 2);
            assert.strictEqual(context.calls.saved[0].cursorTicketId, 2);
            assert.deepStrictEqual(context.calls.saved[1], { cursorUpdatedAt: at(3), cursorTicketId: 3 });
        });

        it('first run saves a baseline without reading pages', async () => {
            const context = createContext({ pages: [[ticket(1)]] });
            await UpdatedTicket.tick(context);
            assert.strictEqual(context.calls.requests.length, 0);
            assert.strictEqual(context.calls.sent.length, 0);
            assert.ok(context.calls.saved[0].cursorUpdatedAt);
        });

        it('skips the tick when the lock is held', async () => {
            const context = createContext({ pages: [[ticket(2)]], state: { cursorUpdatedAt: at(1) }, lockFails: true });
            await UpdatedTicket.tick(context);
            assert.strictEqual(context.calls.requests.length, 0);
        });
    });

    describe('DeletedTicket', () => {

        it('emits only deleted tickets, saves progress per page and caps the pages', async () => {
            const pages = [];
            for (let i = 0; i < lib.MAX_PAGES_PER_TICK + 1; i++) {
                pages.push([ticket(i * 2 + 1, { deleted: true }), ticket(i * 2 + 2, { deleted: false })]);
            }
            const context = createContext({ pages, state: { cursorUpdatedAt: at(0), cursorTicketId: 0 } });
            await DeletedTicket.tick(context);
            assert.strictEqual(context.calls.requests.length, lib.MAX_PAGES_PER_TICK);
            assert.ok(context.calls.requests.every(options => options.url.includes('filter=deleted')));
            assert.strictEqual(context.calls.sent.length, lib.MAX_PAGES_PER_TICK);
            assert.ok(sentIds(context).every(id => id % 2 === 1));
            assert.strictEqual(context.calls.saved.length, lib.MAX_PAGES_PER_TICK);
            assert.ok(context.calls.saved[context.calls.saved.length - 1].resumeUrl);
        });
    });

    describe('NewConversation', () => {

        const flowStartedAt = at(0);

        it('emits new conversations, saves known ids per page and reads at most two pages', async () => {
            const pages = [[ticket(1)], [ticket(2)], [ticket(3)]];
            const conversations = {
                1: [{ id: 10, created_at: at(5), private: false }],
                2: [{ id: 20, created_at: at(6), private: true }],
                3: [{ id: 30, created_at: at(7), private: false }]
            };
            const state = { flowStartedAt, cursorUpdatedAt: at(0), cursorTicketId: 0, knownMaxConvId: {} };
            const context = createContext({ pages, state, conversations });
            await NewConversation.tick(context);

            const ticketPages = context.calls.requests.filter(options => /\/tickets\?/.test(options.url));
            assert.strictEqual(ticketPages.length, 2);
            assert.deepStrictEqual(sentIds(context), [10, 20]);
            assert.strictEqual(context.calls.saved.length, 2);
            assert.deepStrictEqual(context.calls.saved[0].knownMaxConvId, { 1: 10 });
            const saved = context.calls.saved[1];
            assert.deepStrictEqual(saved.knownMaxConvId, { 1: 10, 2: 20 });
            assert.strictEqual(saved.cursorTicketId, 2);
            assert.ok(saved.resumeUrl.includes('page=3'));

            const next = createContext({ pages, state: saved, conversations });
            await NewConversation.tick(next);
            assert.deepStrictEqual(sentIds(next), [30]);
        });

        it('first run records known conversations without emitting', async () => {
            const conversations = { 1: [{ id: 10, created_at: at(-100), private: false }] };
            const context = createContext({ pages: [[ticket(1)]], conversations });
            await NewConversation.tick(context);
            assert.strictEqual(context.calls.sent.length, 0);
            const saved = context.calls.saved[context.calls.saved.length - 1];
            assert.ok(saved.flowStartedAt);
            assert.deepStrictEqual(saved.knownMaxConvId, { 1: 10 });
        });

        it('skips the tick when the lock is held', async () => {
            const context = createContext({ pages: [[ticket(1)]], state: { flowStartedAt }, lockFails: true });
            await NewConversation.tick(context);
            assert.strictEqual(context.calls.requests.length, 0);
            assert.strictEqual(context.calls.saved.length, 0);
        });
    });
});
