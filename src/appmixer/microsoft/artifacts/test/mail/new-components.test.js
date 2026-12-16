const assert = require('assert');
const testUtils = require('../../../../../../test/utils.js');
const FindEmails = require('../../../mail/FindEmails/FindEmails.js');
const ReplyToEmail = require('../../../mail/ReplyToEmail/ReplyToEmail.js');
const ForwardEmail = require('../../../mail/ForwardEmail/ForwardEmail.js');
const SendDraft = require('../../../mail/SendDraft/SendDraft.js');
const CreateFolder = require('../../../mail/CreateFolder/CreateFolder.js');
const SendEmail = require('../../../mail/SendEmail/SendEmail.js');

const BASE = 'https://graph.microsoft.com/v1.0';

describe('microsoft.mail new components', function() {

    let context;

    beforeEach(function() {
        context = testUtils.createMockContext();
        context.messages = { in: { content: {} } };
        context.httpRequest.resolves({ status: 202, data: '' });
    });

    describe('FindEmails', function() {

        it('reads one page of the whole mailbox with a filter and an order', async function() {
            context.messages.in.content = {
                filter: 'isRead eq false',
                orderBy: 'receivedDateTime desc',
                outputType: 'array'
            };
            context.httpRequest.resolves({ data: { value: [{ id: 'm1' }, { id: 'm2' }], '@odata.nextLink': 'next' } });

            await FindEmails.receive(context);

            assert.equal(context.httpRequest.callCount, 1, 'one page only, nextLink is not followed');
            const request = context.httpRequest.firstCall.args[0];
            assert.equal(request.method, 'GET');
            assert.equal(request.url, BASE + '/me/messages');
            assert.deepEqual(request.params, {
                '$top': 100,
                '$filter': 'isRead eq false',
                '$orderby': 'receivedDateTime desc'
            });
            assert.deepEqual(context.sendJson.firstCall.args, [{ result: [{ id: 'm1' }, { id: 'm2' }], count: 2 }, 'out']);
        });

        it('searches a folder, quotes the KQL query and drops the order', async function() {
            context.messages.in.content = {
                folderId: 'sentitems',
                search: 'from:alice@contoso.com',
                orderBy: 'receivedDateTime desc',
                outputType: 'first'
            };
            context.httpRequest.resolves({ data: { value: [{ id: 'm1', subject: 'Hi' }] } });

            await FindEmails.receive(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.equal(request.url, BASE + '/me/mailFolders/sentitems/messages');
            assert.deepEqual(request.params, { '$top': 100, '$search': '"from:alice@contoso.com"' });
            assert.deepEqual(context.sendJson.firstCall.args, [{ id: 'm1', subject: 'Hi', index: 0, count: 1 }, 'out']);
        });

        it('keeps a search query the user already quoted', async function() {
            context.messages.in.content = { search: '"pizza"', outputType: 'array' };
            context.httpRequest.resolves({ data: { value: [{ id: 'm1' }] } });

            await FindEmails.receive(context);

            assert.equal(context.httpRequest.firstCall.args[0].params['$search'], '"pizza"');
        });

        it('sends to notFound when nothing matches', async function() {
            context.messages.in.content = { filter: "subject eq 'none'", outputType: 'first' };
            context.httpRequest.resolves({ data: { value: [] } });

            await FindEmails.receive(context);

            assert.deepEqual(context.sendJson.firstCall.args, [{}, 'notFound']);
        });

        it('generates output options without calling the API', async function() {
            context.properties = { generateOutputPortOptions: true };
            context.messages.in.content = { outputType: 'object' };

            await FindEmails.receive(context);

            assert.equal(context.httpRequest.callCount, 0);
            const options = context.sendJson.firstCall.args[0];
            assert.ok(options.find(option => option.value === 'id'));
            assert.ok(options.find(option => option.value === 'from'));
        });
    });

    describe('ReplyToEmail', function() {

        it('requires Message ID', async function() {
            await assert.rejects(ReplyToEmail.receive(context), /Message ID is required/);
            assert.equal(context.httpRequest.callCount, 0);
        });

        it('replies with a comment and adds CC/BCC through the message object', async function() {
            context.messages.in.content = {
                messageId: 'msg-1',
                comment: 'Thanks!',
                ccRecipients: 'a@contoso.com, b@contoso.com',
                bccRecipients: 'c@contoso.com'
            };

            await ReplyToEmail.receive(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.equal(request.method, 'POST');
            assert.equal(request.url, BASE + '/me/messages/msg-1/reply');
            assert.deepEqual(request.data, {
                comment: 'Thanks!',
                message: {
                    ccRecipients: [
                        { emailAddress: { address: 'a@contoso.com' } },
                        { emailAddress: { address: 'b@contoso.com' } }
                    ],
                    bccRecipients: [{ emailAddress: { address: 'c@contoso.com' } }]
                }
            });
            assert.deepEqual(context.sendJson.firstCall.args, [{ messageId: 'msg-1' }, 'out']);
        });

        it('uses replyAll with only the comment', async function() {
            context.messages.in.content = { messageId: 'msg-1', comment: 'All good', replyAll: true };

            await ReplyToEmail.receive(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.equal(request.url, BASE + '/me/messages/msg-1/replyAll');
            assert.deepEqual(request.data, { comment: 'All good' });
        });

        it('rejects CC on a reply all', async function() {
            context.messages.in.content = { messageId: 'msg-1', replyAll: true, ccRecipients: 'a@contoso.com' };

            await assert.rejects(ReplyToEmail.receive(context), /only be added to a reply/);
            assert.equal(context.httpRequest.callCount, 0);
        });
    });

    describe('ForwardEmail', function() {

        it('requires Message ID and To', async function() {
            context.messages.in.content = { toRecipients: 'a@contoso.com' };
            await assert.rejects(ForwardEmail.receive(context), /Message ID is required/);
            context.messages.in.content = { messageId: 'msg-1', toRecipients: ' , ' };
            await assert.rejects(ForwardEmail.receive(context), /To is required/);
            assert.equal(context.httpRequest.callCount, 0);
        });

        it('forwards to the recipients with a comment', async function() {
            context.messages.in.content = { messageId: 'msg-1', toRecipients: 'a@contoso.com,b@contoso.com', comment: 'FYI' };

            await ForwardEmail.receive(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.equal(request.method, 'POST');
            assert.equal(request.url, BASE + '/me/messages/msg-1/forward');
            assert.deepEqual(request.data, {
                comment: 'FYI',
                toRecipients: [
                    { emailAddress: { address: 'a@contoso.com' } },
                    { emailAddress: { address: 'b@contoso.com' } }
                ]
            });
        });
    });

    describe('SendDraft', function() {

        it('requires Message ID', async function() {
            await assert.rejects(SendDraft.receive(context), /Message ID is required/);
        });

        it('posts to the send endpoint without a body', async function() {
            context.messages.in.content = { messageId: 'draft/1' };

            await SendDraft.receive(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.equal(request.method, 'POST');
            assert.equal(request.url, BASE + '/me/messages/draft%2F1/send');
            assert.equal(request.data, undefined);
            assert.deepEqual(context.sendJson.firstCall.args, [{ messageId: 'draft/1' }, 'out']);
        });
    });

    describe('CreateFolder', function() {

        it('requires Folder Name', async function() {
            await assert.rejects(CreateFolder.receive(context), /Folder Name is required/);
        });

        it('creates the folder and returns it', async function() {
            context.messages.in.content = { displayName: 'Customers', isHidden: true };
            context.httpRequest.resolves({ data: { id: 'f1', displayName: 'Customers', isHidden: true } });

            await CreateFolder.receive(context);

            const request = context.httpRequest.firstCall.args[0];
            assert.equal(request.method, 'POST');
            assert.equal(request.url, BASE + '/me/mailFolders');
            assert.deepEqual(request.data, { displayName: 'Customers', isHidden: true });
            assert.deepEqual(context.sendJson.firstCall.args, [{ id: 'f1', displayName: 'Customers', isHidden: true }, 'out']);
        });

        it('leaves isHidden out when it is not set', async function() {
            context.messages.in.content = { displayName: 'Customers' };
            context.httpRequest.resolves({ data: { id: 'f1' } });

            await CreateFolder.receive(context);

            assert.deepEqual(context.httpRequest.firstCall.args[0].data, { displayName: 'Customers' });
        });
    });

    describe('SendEmail', function() {

        it('sends CC and BCC recipients', async function() {
            context.messages.in.content = {
                toRecipients: 'to@contoso.com',
                ccRecipients: 'cc@contoso.com',
                bccRecipients: ' bcc1@contoso.com, bcc2@contoso.com',
                subject: 'Hello',
                content: 'Body'
            };

            await SendEmail.receive(context);

            const { message } = context.httpRequest.firstCall.args[0].data;
            assert.deepEqual(message.ccRecipients, [{ emailAddress: { address: 'cc@contoso.com' } }]);
            assert.deepEqual(message.bccRecipients, [
                { emailAddress: { address: 'bcc1@contoso.com' } },
                { emailAddress: { address: 'bcc2@contoso.com' } }
            ]);
        });

        it('leaves BCC out when it is not set', async function() {
            context.messages.in.content = { toRecipients: 'to@contoso.com', content: 'Body' };

            await SendEmail.receive(context);

            const { message } = context.httpRequest.firstCall.args[0].data;
            assert.equal(message.bccRecipients, undefined);
            assert.equal(message.ccRecipients, undefined);
        });
    });
});
