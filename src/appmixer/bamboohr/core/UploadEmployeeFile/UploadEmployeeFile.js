'use strict';

const lib = require('../../lib');

// BambooHR accepts files up to 20 MB.
const MAX_SIZE = 20 * 1024 * 1024;

module.exports = {

    async receive(context) {

        const { employeeId, fileId, categoryId, fileName, share } = context.messages.in.content;
        const id = lib.requireId(context, employeeId, 'Employee ID');
        const category = lib.requireId(context, categoryId, 'Category ID');
        if (!fileId) {
            throw new context.CancelError('File is required!');
        }

        const fileInfo = await context.getFileInfo(fileId);
        if (fileInfo && fileInfo.length > MAX_SIZE) {
            throw new context.CancelError(`The file is ${fileInfo.length} bytes; BambooHR accepts up to 20 MB.`);
        }
        const content = await context.loadFile(fileId);
        const name = fileName || (fileInfo && fileInfo.filename) || 'file';

        const multipart = lib.buildMultipart(
            { fileName: name, category, share: share === true || share === 'true' ? 'yes' : 'no' },
            { name: 'file', filename: name, contentType: fileInfo && fileInfo.contentType, content }
        );
        const response = await lib.request(context, {
            method: 'POST',
            path: `/api/v1/employees/${id}/files`,
            headers: { 'Content-Type': multipart.contentType },
            data: multipart.body
        });

        // 201 with the new file in the Location header (…/files/412).
        return context.sendJson(lib.withoutNulls({
            id: lib.idFromCreated(response),
            employeeId: id,
            fileName: name,
            categoryId: category
        }), 'out');
    }
};
