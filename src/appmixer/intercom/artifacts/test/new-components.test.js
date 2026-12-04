'use strict';

const assert = require('assert');

const lib = require('../../lib');
const NewConversation = require('../../core/NewConversation/NewConversation');
const NewContact = require('../../core/NewContact/NewContact');
const ManageConversation = require('../../core/ManageConversation/ManageConversation');
const AddTagToContact = require('../../core/AddTagToContact/AddTagToContact');
const CreateNote = require('../../core/CreateNote/CreateNote');
const CreateTicket = require('../../core/CreateTicket/CreateTicket');
const ListTicketTypes = require('../../core/ListTicketTypes/ListTicketTypes');
const CreateContact = require('../../core/CreateContact/CreateContact');
const UpdateContact = require('../../core/UpdateContact/UpdateContact');

class CancelError extends Error {}

/**
 * A minimal component context. `responses` are returned by httpRequest in order.
 */
function createContext({ input = {}, properties = {}, state = {}, responses = [] } = {}) {

    const requests = [];
    const sent = [];
    const saved = [];
    const cache = new Map();
    return {
        requests,
        sent,
        saved,
        CancelError,
        auth: { accessToken: 'token-1', profileInfo: { id: '991' } },
        config: {},
        properties,
        state,
        messages: { in: { content: input } },
        httpRequest: async (options) => {
            requests.push(options);
            const next = responses.shift();
            if (next instanceof Error) {
                throw next;
            }
            return { data: next || {} };
        },
        sendJson: async (data, port) => {
            sent.push({ data, port });
        },
        saveState: async (newState) => {
            saved.push(newState);
        },
        lock: async () => ({ unlock: () => {} }),
        staticCache: {
            get: async (key) => cache.get(key),
            set: async (key, value) => {
                cache.set(key, value);
            }
        }
    };
}

const conversation = (id, createdAt) => ({ type: 'conversation', id, created_at: createdAt });

describe('intercom: triggers', () => {

    it('NewConversation: first tick records the page and emits nothing', async () => {

        const context = createContext({
            responses: [{ conversations: [conversation('2', 200), conversation('1', 100)], total_count: 2 }]
        });
        await NewConversation.tick(context);

        assert.strictEqual(context.sent.length, 0);
        assert.deepStrictEqual(context.saved[0], { known: ['2', '1'], floor: null });
        const request = context.requests[0];
        assert.strictEqual(request.method, 'POST');
        assert.strictEqual(request.url, 'https://api.intercom.io/conversations/search');
        assert.deepStrictEqual(request.data.sort, { field: 'created_at', order: 'descending' });
        assert.strictEqual(request.data.pagination.per_page, 150);
        assert.strictEqual(request.data.query.field, 'created_at');
        assert.strictEqual(request.data.query.operator, '>');
        assert.strictEqual(request.headers['Intercom-Version'], '2.14');
    });

    it('NewConversation: emits unseen conversations oldest first', async () => {

        const context = createContext({
            state: { known: ['1'], floor: null },
            responses: [{
                conversations: [conversation('3', 300), conversation('2', 200), conversation('1', 100)],
                total_count: 3
            }]
        });
        await NewConversation.tick(context);

        assert.deepStrictEqual(context.sent.map(s => s.data.id), ['2', '3']);
        assert.ok(context.sent.every(s => s.port === 'out'));
        assert.deepStrictEqual(context.saved[0], { known: ['3', '2', '1'], floor: null });
    });

    it('NewConversation: an empty page while conversations are known keeps the state', async () => {

        const context = createContext({
            state: { known: ['1'], floor: null },
            responses: [{ conversations: [], total_count: 0 }]
        });
        await NewConversation.tick(context);

        assert.strictEqual(context.sent.length, 0);
        assert.strictEqual(context.saved.length, 0);
    });

    it('NewConversation: an old conversation pulled onto a truncated page is not new', async () => {

        // Previous tick read a truncated page whose oldest item was created at 200.
        const context = createContext({
            state: { known: ['3', '2'], floor: 200 },
            responses: [{
                conversations: [conversation('3', 300), conversation('1', 150)],
                total_count: 500
            }]
        });
        await NewConversation.tick(context);

        assert.strictEqual(context.sent.length, 0);
        assert.deepStrictEqual(context.saved[0], { known: ['3', '1'], floor: 150 });
    });

    it('NewConversation: test() emits the newest conversation without writing state', async () => {

        const context = createContext({ responses: [{ conversations: [conversation('9', 900)], total_count: 40 }] });
        await NewConversation.test(context);

        assert.strictEqual(context.requests[0].data.pagination.per_page, 1);
        assert.deepStrictEqual(context.sent, [{ data: conversation('9', 900), port: 'out' }]);
        assert.strictEqual(context.saved.length, 0);
    });

    it('NewConversation: test() throws when there is no conversation', async () => {

        const context = createContext({ responses: [{ conversations: [], total_count: 0 }] });
        await assert.rejects(() => NewConversation.test(context), CancelError);
    });

    it('NewContact: filters by role and reads the data collection', async () => {

        const context = createContext({
            properties: { role: 'lead' },
            state: { known: ['a'] },
            responses: [{ data: [{ id: 'b', created_at: 20 }, { id: 'a', created_at: 10 }], total_count: 2 }]
        });
        await NewContact.tick(context);

        const request = context.requests[0];
        assert.strictEqual(request.url, 'https://api.intercom.io/contacts/search');
        assert.strictEqual(request.data.query.operator, 'AND');
        assert.deepStrictEqual(request.data.query.value[1], { field: 'role', operator: '=', value: 'lead' });
        assert.deepStrictEqual(context.sent.map(s => s.data.id), ['b']);
    });

    it('NewContact: without a role searches all contacts with one filter', async () => {

        const context = createContext({ responses: [{ data: [{ id: 'a', created_at: 10 }], total_count: 1 }] });
        await NewContact.test(context);

        assert.strictEqual(context.requests[0].data.query.field, 'created_at');
        assert.strictEqual(context.sent[0].data.id, 'a');
    });
});

describe('intercom: actions', () => {

    it('ManageConversation: close sends type admin and the connected admin', async () => {

        const context = createContext({
            input: { conversationId: '123', action: 'close', body: 'Resolved.' },
            responses: [{ id: '123', state: 'closed' }]
        });
        await ManageConversation.receive(context);

        const request = context.requests[0];
        assert.strictEqual(request.url, 'https://api.intercom.io/conversations/123/parts');
        assert.deepStrictEqual(request.data, { message_type: 'close', admin_id: '991', type: 'admin', body: 'Resolved.' });
        assert.strictEqual(context.sent[0].data.state, 'closed');
    });

    it('ManageConversation: snooze converts the date to UNIX seconds', async () => {

        const context = createContext({
            input: { conversationId: '123', action: 'snoozed', adminId: '5', snoozedUntil: '2026-12-31T00:00:00Z' }
        });
        await ManageConversation.receive(context);

        assert.deepStrictEqual(context.requests[0].data, {
            message_type: 'snoozed', admin_id: '5', snoozed_until: 1798675200
        });
    });

    it('ManageConversation: assignment to a team', async () => {

        const context = createContext({
            input: { conversationId: '123', action: 'assignment', assigneeType: 'team', assigneeId: 77 }
        });
        await ManageConversation.receive(context);

        assert.deepStrictEqual(context.requests[0].data, {
            message_type: 'assignment', admin_id: '991', type: 'team', assignee_id: '77'
        });
    });

    it('ManageConversation: open sends no body', async () => {

        const context = createContext({ input: { conversationId: '123', action: 'open', body: 'ignored' } });
        await ManageConversation.receive(context);

        assert.deepStrictEqual(context.requests[0].data, { message_type: 'open', admin_id: '991' });
    });

    it('ManageConversation: snooze without a date and assignment without an assignee are rejected', async () => {

        await assert.rejects(() => ManageConversation.receive(createContext({
            input: { conversationId: '1', action: 'snoozed' }
        })), CancelError);
        await assert.rejects(() => ManageConversation.receive(createContext({
            input: { conversationId: '1', action: 'assignment' }
        })), CancelError);
        await assert.rejects(() => ManageConversation.receive(createContext({
            input: { conversationId: '1', action: 'delete' }
        })), CancelError);
    });

    it('AddTagToContact posts the tag ID', async () => {

        const context = createContext({
            input: { contactId: 'c1', tagId: 7 },
            responses: [{ type: 'tag', id: '7', name: 'VIP' }]
        });
        await AddTagToContact.receive(context);

        assert.strictEqual(context.requests[0].url, 'https://api.intercom.io/contacts/c1/tags');
        assert.deepStrictEqual(context.requests[0].data, { id: '7' });
        assert.strictEqual(context.sent[0].data.name, 'VIP');
    });

    it('CreateNote posts body and optional admin', async () => {

        const context = createContext({ input: { contactId: 'c1', body: 'Hello', adminId: '5' } });
        await CreateNote.receive(context);

        assert.strictEqual(context.requests[0].url, 'https://api.intercom.io/contacts/c1/notes');
        assert.deepStrictEqual(context.requests[0].data, { body: 'Hello', admin_id: '5' });
    });

    it('CreateTicket builds contacts, default attributes and assignment', async () => {

        const context = createContext({
            input: {
                ticketTypeId: 88,
                contactEmail: 'jane@example.com',
                title: 'Login fails',
                description: 'Nothing happens.',
                ticketAttributes: '{"priority": "high"}',
                teamAssigneeId: '8'
            },
            responses: [{ type: 'ticket', id: '626' }]
        });
        await CreateTicket.receive(context);

        assert.strictEqual(context.requests[0].url, 'https://api.intercom.io/tickets');
        assert.deepStrictEqual(context.requests[0].data, {
            ticket_type_id: '88',
            contacts: [{ email: 'jane@example.com' }],
            ticket_attributes: {
                priority: 'high',
                '_default_title_': 'Login fails',
                '_default_description_': 'Nothing happens.'
            },
            assignment: { team_assignee_id: '8' }
        });
        assert.strictEqual(context.sent[0].data.id, '626');
    });

    it('CreateTicket prefers the contact ID and requires a contact', async () => {

        const context = createContext({ input: { ticketTypeId: '1', contactId: 'c1', contactEmail: 'x@example.com' } });
        await CreateTicket.receive(context);
        assert.deepStrictEqual(context.requests[0].data.contacts, [{ id: 'c1' }]);

        await assert.rejects(() => CreateTicket.receive(createContext({ input: { ticketTypeId: '1' } })), CancelError);
        await assert.rejects(() => CreateTicket.receive(createContext({
            input: { ticketTypeId: '1', contactId: 'c1', ticketAttributes: '[1]' }
        })), CancelError);
    });

    it('CreateContact and UpdateContact send custom attributes', async () => {

        const create = createContext({ input: { email: 'a@example.com', customAttributes: '{"plan": "pro", "seats": 5}' } });
        await CreateContact.receive(create);
        assert.deepStrictEqual(create.requests[0].data.custom_attributes, { plan: 'pro', seats: 5 });

        const update = createContext({ input: { contact_id: 'c1', customAttributes: { plan: 'free' } } });
        await UpdateContact.receive(update);
        assert.deepStrictEqual(update.requests[0].data, { custom_attributes: { plan: 'free' } });

        const invalid = createContext({ input: { email: 'a@example.com', customAttributes: 'plan=pro' } });
        await assert.rejects(() => CreateContact.receive(invalid), CancelError);

        const none = createContext({ input: { email: 'a@example.com', customAttributes: '' } });
        await CreateContact.receive(none);
        assert.strictEqual(none.requests[0].data.custom_attributes, undefined);
    });
});

describe('intercom: ListTicketTypes source', () => {

    it('lists the ticket types that are not archived and maps them to options', async () => {

        const context = createContext({
            properties: { isSource: true },
            responses: [{ data: [
                { id: 88, name: 'Bug', category: 'Customer', archived: false },
                { id: 89, name: 'Old', category: 'Tracker', archived: true }
            ] }]
        });
        await ListTicketTypes.receive(context);

        const { result } = context.sent[0].data;
        assert.deepStrictEqual(result, [{ id: '88', name: 'Bug', category: 'Customer' }]);
        assert.deepStrictEqual(ListTicketTypes.toSelectArray({ result }), [{ label: 'Bug (Customer)', value: '88' }]);
    });

    it('caches the source call', async () => {

        const context = createContext({ properties: { isSource: true }, responses: [{ data: [] }] });
        await ListTicketTypes.receive(context);
        await ListTicketTypes.receive(context);

        assert.strictEqual(context.requests.length, 1);
    });

    it('returns no options instead of failing when called as a source', async () => {

        const context = createContext({ properties: { isSource: true }, responses: [new Error('401')] });
        await ListTicketTypes.receive(context);
        assert.deepStrictEqual(context.sent[0].data, { result: [] });

        const flow = createContext({ responses: [new Error('401')] });
        await assert.rejects(() => ListTicketTypes.receive(flow), /401/);
    });
});

describe('intercom: lib', () => {

    it('toUnixSeconds accepts ISO dates and UNIX seconds', () => {

        const context = createContext();
        assert.strictEqual(lib.toUnixSeconds(context, '2026-12-31T00:00:00Z', 'Date'), 1798675200);
        assert.strictEqual(lib.toUnixSeconds(context, '1798675200', 'Date'), 1798675200);
        assert.throws(() => lib.toUnixSeconds(context, 'tomorrow', 'Date'), CancelError);
    });
});
