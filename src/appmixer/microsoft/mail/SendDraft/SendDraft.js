'use strict';

const { makeRequest } = require('../commons');

module.exports = {

    async receive(context) {

        const { messageId } = context.messages.in.content;

        if (!messageId) {
            throw new context.CancelError('Message ID is required!');
        }

        // Sends an existing draft. No request body; 202 Accepted, no response body.
        // The sent message is saved to Sent Items under a new ID.
        await makeRequest(context, {
            path: `/me/messages/${encodeURIComponent(messageId)}/send`,
            method: 'POST'
        });

        return context.sendJson({ messageId }, 'out');
    }
};
