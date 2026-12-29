'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { contactId } = context.messages.in.content;

        if (!contactId) {
            throw new context.CancelError('Contact ID is required!');
        }

        await lib.apiRequest(context, { method: 'POST', path: '/v2/unsubscribes/contacts/' + lib.segment(contactId) });
        return context.sendJson({ contactId: String(contactId).trim(), unsubscribed: true }, 'out');
    }
};
