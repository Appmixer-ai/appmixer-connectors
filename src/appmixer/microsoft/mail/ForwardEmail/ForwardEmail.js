'use strict';

const { makeRequest } = require('../commons');
const lib = require('../lib');

module.exports = {

    async receive(context) {

        const { messageId, toRecipients, comment = '' } = context.messages.in.content;

        if (!messageId) {
            throw new context.CancelError('Message ID is required!');
        }
        const recipients = lib.toRecipients(toRecipients);
        if (!recipients) {
            throw new context.CancelError('To is required!');
        }

        // 202 Accepted, no response body.
        await makeRequest(context, {
            path: `/me/messages/${encodeURIComponent(messageId)}/forward`,
            method: 'POST',
            data: { comment, toRecipients: recipients }
        });

        return context.sendJson({ messageId }, 'out');
    }
};
