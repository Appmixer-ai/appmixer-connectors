'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { documentId } = context.messages.in.content;
        if (lib.isEmpty(documentId)) {
            throw new context.CancelError('Document ID is required!');
        }
        const id = lib.requireId(context, documentId, 'Document ID');

        const response = await lib.request(context, {
            path: '/v2/document-management/documents/' + id + '/download',
            headers: { 'Accept': '*/*' },
            responseType: 'arraybuffer'
        });
        const headers = response.headers || {};
        const content = Buffer.from(response.data);
        const fileName = lib.fileNameFromDisposition(headers['content-disposition'])
            || ('personio-document-' + decodeURIComponent(id));
        const contentType = headers['content-type'] ? String(headers['content-type']).split(';')[0].trim() : undefined;

        const saved = await context.saveFileStream(fileName, content);
        return context.sendJson(lib.compact({
            fileId: saved.fileId,
            fileName,
            contentType,
            size: content.length
        }), 'out');
    }
};
