'use strict';

const lib = require('../../lib');

// DELETE /docs/{docId} - https://coda.io/developers/apis/v1#operation/deleteDoc
module.exports = {

    async receive(context) {

        const { docId } = context.messages.in.content;

        if (!docId) {
            throw new context.CancelError('Doc is required!');
        }

        await lib.request(context, { method: 'DELETE', path: '/docs/' + lib.segment(context, docId, 'Doc') });
        return context.sendJson({}, 'out');
    }
};
