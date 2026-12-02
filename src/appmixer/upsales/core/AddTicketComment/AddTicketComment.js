'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { ticketId, description, isPublic, userId } = context.messages.in.content;

        if (!ticketId) {
            throw new context.CancelError('Ticket ID is required!');
        }
        if (!description) {
            throw new context.CancelError('Text is required!');
        }
        if (!userId) {
            throw new context.CancelError('Author is required!');
        }

        const body = lib.compact({
            description,
            isPublic: isPublic === true || isPublic === 'true',
            user: lib.ref(userId),
            ticket: lib.ref(ticketId)
        });

        // https://api.upsales.com/ - Comments: POST /comments with a ticket reference.
        // POST /tickets/{id}/comment answers 400 error.invalid.params for every body
        // (checked live on 2026-11-30, the documented example included).
        const { data } = await lib.request(context, { method: 'POST', path: '/comments', data: body });
        return context.sendJson(data.data, 'out');
    }
};
