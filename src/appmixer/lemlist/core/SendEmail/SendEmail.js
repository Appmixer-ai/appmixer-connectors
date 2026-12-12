'use strict';

const lib = require('../../lib');

/**
 * The sender of a mailbox: lemlist needs the user who owns the mailbox (sendUserId) and an address
 * of the mailbox (sendUserEmail) next to its ID. Both come from GET /senders.
 */
async function resolveSender(context, mailboxId, fromEmail) {

    const { data } = await lib.apiRequest(context, { path: '/senders' });
    const senders = (data && data.data && data.data.senders) || [];
    for (const sender of senders) {
        const channel = (sender.channels || []).find(item => item.type === 'email' && item.id === mailboxId);
        if (channel) {
            return { sendUserId: sender.userId, sendUserEmail: fromEmail || channel.label };
        }
    }
    throw new context.CancelError('Mailbox ' + mailboxId + ' was not found among the email mailboxes of the team.');
}

module.exports = {

    async receive(context) {

        const {
            mailboxId, fromEmail, leadId, contactId, subject, message, cc, replyToActivityId
        } = context.messages.in.content;

        if (!mailboxId) {
            throw new context.CancelError('Mailbox is required!');
        }
        if (!message) {
            throw new context.CancelError('Message is required!');
        }
        if (!leadId && !contactId) {
            throw new context.CancelError('Lead ID or Contact ID is required!');
        }
        if (!subject && !replyToActivityId) {
            throw new context.CancelError('Subject is required unless the email replies to a thread.');
        }

        const sender = await resolveSender(context, mailboxId, fromEmail);
        const body = lib.compact({
            sendUserId: sender.sendUserId,
            sendUserEmail: sender.sendUserEmail,
            sendUserMailboxId: mailboxId,
            contactId,
            leadId,
            subject,
            message,
            replyToActivityId
        });
        if (cc) {
            body.cc = lib.normalizeMultiselectInput(cc, context, 'CC');
        }

        const { data } = await lib.apiRequest(context, { method: 'POST', path: '/inbox/email', data: body });
        return context.sendJson({ ok: !!(data && data.ok), contactId: (data && data.contactId) || contactId }, 'out');
    }
};
