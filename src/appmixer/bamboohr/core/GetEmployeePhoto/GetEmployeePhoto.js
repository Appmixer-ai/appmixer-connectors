'use strict';

const lib = require('../../lib');

const SIZES = ['original', 'large', 'medium', 'small', 'xs', 'tiny'];

module.exports = {

    async receive(context) {

        const { employeeId, size = 'large' } = context.messages.in.content;
        const id = lib.requireId(context, employeeId, 'Employee ID');
        if (!SIZES.includes(size)) {
            throw new context.CancelError(`Size must be one of ${SIZES.join(', ')}.`);
        }

        const response = await lib.request(context, {
            path: `/api/v1/employees/${id}/photo/${size}`,
            headers: { 'Accept': '*/*' },
            responseType: 'arraybuffer'
        });
        const headers = response.headers || {};
        const contentType = headers['content-type'] || 'application/octet-stream';
        const fileName = lib.fileNameFromDisposition(headers['content-disposition']) || `employee-${id}-${size}.jpg`;
        const content = Buffer.from(response.data);
        const saved = await context.saveFileStream(fileName, content);
        return context.sendJson({ fileId: saved.fileId, fileName, fileSize: content.length, contentType }, 'out');
    }
};
