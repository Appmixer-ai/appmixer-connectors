'use strict';

const lib = require('../../lib');

const MAX_FILE_SIZE = 30 * 1024 * 1024;

module.exports = {

    async receive(context) {

        const { personId, fileId, categoryId, title, comment, date } = context.messages.in.content;
        lib.requireId(context, personId, 'Person ID');
        lib.requireId(context, categoryId, 'Document Category');
        if (lib.isEmpty(fileId)) {
            throw new context.CancelError('File is required!');
        }

        const fileInfo = await context.getFileInfo(fileId);
        if (fileInfo && fileInfo.length > MAX_FILE_SIZE) {
            throw new context.CancelError('Personio accepts documents of up to 30 MB.');
        }
        const content = await context.loadFile(fileId);
        const filename = (fileInfo && fileInfo.filename) || 'document';
        const documentDate = lib.toDate(context, date, 'Date');

        // v2 has no upload endpoint yet: POST /v1/company/documents (multipart) takes the same token.
        const { body, contentType } = lib.buildMultipart({
            title: lib.isEmpty(title) ? filename : String(title),
            employee_id: String(personId).trim(),
            category_id: String(categoryId).trim(),
            comment: lib.isEmpty(comment) ? undefined : String(comment),
            date: documentDate
        }, {
            name: 'file',
            filename,
            contentType: (fileInfo && fileInfo.contentType) || 'application/octet-stream',
            content
        });

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/v1/company/documents',
            headers: { 'Content-Type': contentType },
            data: body
        });
        const document = (data && data.data) || {};
        const attributes = document.attributes || {};
        const category = attributes.category || {};
        return context.sendJson(lib.compact({
            id: lib.isEmpty(document.id) ? undefined : String(document.id),
            title: attributes.title,
            date: attributes.date,
            comment: attributes.comment,
            categoryId: lib.isEmpty(category.id) ? String(categoryId).trim() : String(category.id),
            personId: String(personId).trim()
        }), 'out');
    }
};
