'use strict';

const lib = require('../../lib');

// POST /api/{Files interface}(<Employee_number>)/Documents, multipart/form-data:
//   json  - {"Date":"2024-03-15","Type_of_document":"Employee CV from ATS"}
//   Files - the file
// Sympa answers 204 with Location: GenericFiles(35830)/Documents(<document GUID>).
module.exports = {

    async receive(context) {

        const { interfaceName, employeeNumber, fileId, documentType, date, fileName } = context.messages.in.content;

        const name = lib.requireInterface(context, interfaceName);
        const employee = lib.requireKey(context, employeeNumber, 'Employee Number');
        if (!fileId) {
            throw new context.CancelError('File is required!');
        }
        if (!documentType || !String(documentType).trim()) {
            throw new context.CancelError('Document Type is required!');
        }
        const documentDate = lib.odataDate(context, date, 'Date') || new Date().toISOString().slice(0, 10);

        let fileInfo;
        try {
            fileInfo = await context.getFileInfo(fileId);
        } catch (err) {
            fileInfo = null;
        }
        if (!fileInfo) {
            throw new context.CancelError(`File ${fileId} was not found in Appmixer file storage.`);
        }
        const content = await lib.readStream(await context.getFileReadStream(fileId));

        const { body, contentType } = lib.buildMultipart([
            {
                name: 'json',
                value: JSON.stringify({ Date: documentDate, Type_of_document: String(documentType).trim() })
            },
            {
                name: 'Files',
                value: content,
                filename: (fileName && String(fileName).trim()) || fileInfo.filename || 'document',
                contentType: fileInfo.contentType || 'application/octet-stream'
            }
        ]);

        const response = await lib.request(context, {
            method: 'POST',
            path: `/${name}(${encodeURIComponent(employee)})/Documents`,
            headers: { 'Content-Type': contentType },
            data: body
        });
        const location = lib.locationOf(response);

        return context.sendJson({
            documentId: lib.parseLocationKey(location),
            employeeNumber: employee,
            location
        }, 'out');
    }
};
