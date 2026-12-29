'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { documentId } = context.messages.in.content;
        if (lib.isEmpty(documentId)) {
            throw new context.CancelError('Document ID is required!');
        }
        const id = lib.requireId(context, documentId, 'Document ID');

        await lib.request(context, { method: 'DELETE', path: '/v2/document-management/documents/' + id });
        return context.sendJson({}, 'out');
    }
};
