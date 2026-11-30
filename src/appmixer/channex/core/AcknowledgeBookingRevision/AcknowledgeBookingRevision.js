'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { revisionId } = context.messages.in.content;
        if (!revisionId) {
            throw new context.CancelError('Revision ID is required!');
        }
        await lib.apiRequest(context, { method: 'POST', path: '/booking_revisions/' + encodeURIComponent(revisionId) + '/ack' });
        return context.sendJson({ revisionId }, 'out');
    }
};
