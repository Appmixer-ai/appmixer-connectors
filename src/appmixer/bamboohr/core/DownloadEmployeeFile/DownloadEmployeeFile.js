'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { employeeId, employeeFileId } = context.messages.in.content;
        if (employeeId === undefined || employeeId === null || employeeId === '') {
            throw new context.CancelError('Employee ID is required!');
        }
        if (employeeFileId === undefined || employeeFileId === null || employeeFileId === '') {
            throw new context.CancelError('Employee File ID is required!');
        }
        const id = lib.requireId(context, employeeId, 'Employee ID');
        const fileId = lib.requireId(context, employeeFileId, 'Employee File ID');

        const response = await lib.request(context, {
            path: `/api/v1/employees/${id}/files/${fileId}`,
            headers: { 'Accept': '*/*' },
            responseType: 'arraybuffer'
        });
        const headers = response.headers || {};
        const contentType = headers['content-type'] || 'application/octet-stream';
        const fileName = lib.fileNameFromDisposition(headers['content-disposition']) || `bamboohr-file-${fileId}`;
        const content = Buffer.from(response.data);
        const saved = await context.saveFileStream(fileName, content);
        return context.sendJson({ fileId: saved.fileId, fileName, fileSize: content.length, contentType }, 'out');
    }
};
