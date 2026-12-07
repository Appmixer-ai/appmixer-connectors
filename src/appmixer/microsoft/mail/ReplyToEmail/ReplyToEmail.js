'use strict';

const { makeRequest } = require('../commons');
const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { messageId, comment = '', replyAll, ccRecipients, bccRecipients } = context.messages.in.content;

        if (!messageId) {
            throw new context.CancelError('Message ID is required!');
        }

        const cc = lib.toRecipients(ccRecipients);
        const bcc = lib.toRecipients(bccRecipients);
        const data = { comment };

        if (replyAll) {
            // POST /messages/{id}/replyAll documents only the comment parameter.
            if (cc || bcc) {
                throw new context.CancelError('CC and BCC can only be added to a reply, not to a reply all.');
            }
        } else if (cc || bcc) {
            // "message: Any writeable properties to update in the reply message."
            data.message = {};
            if (cc) data.message.ccRecipients = cc;
            if (bcc) data.message.bccRecipients = bcc;
        }

        // 202 Accepted, no response body.
        await makeRequest(context, {
            path: `/me/messages/${encodeURIComponent(messageId)}/${replyAll ? 'replyAll' : 'reply'}`,
            method: 'POST',
            data
        });

        return context.sendJson({ messageId }, 'out');
    }
};
