'use strict';

const crypto = require('crypto');
const pathModule = require('path');
const lib = require('../../lib');

// accounting:documents: at most 20 MB per file, ZIP files are rejected
// (https://developer.datev.de/en/product-detail/accounting-documents/2.0/overview).
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The content type of the file part has to match the file (DATEV). Used when the stored file
// carries no specific type.
const MEDIA_TYPES = {
    '.pdf': 'application/pdf',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.tif': 'image/tiff',
    '.tiff': 'image/tiff',
    '.xml': 'application/xml'
};

/**
 * The media type of a file: the stored one when it is specific, otherwise by extension.
 * @param {string} fileName
 * @param {string} [contentType]
 * @returns {string}
 */
const mediaType = (fileName, contentType) => {

    if (contentType && contentType !== 'application/octet-stream') {
        return contentType;
    }
    return MEDIA_TYPES[pathModule.extname(fileName).toLowerCase()] || 'application/octet-stream';
};

/**
 * A multipart/form-data body with the parts the documents API reads: "file" (one file) and
 * "metadata" (JSON).
 * @param {{ name: string, content: Buffer, contentType: string }} file
 * @param {object} [metadata]
 * @returns {{ body: Buffer, contentType: string }}
 */
const multipartBody = (file, metadata) => {

    const boundary = '----appmixer' + crypto.randomBytes(12).toString('hex');
    const safeName = String(file.name).replace(/["\r\n]/g, '_');
    const parts = [
        Buffer.from('--' + boundary + '\r\n'
            + 'Content-Disposition: form-data; name="file"; filename="' + safeName + '"\r\n'
            + 'Content-Type: ' + file.contentType + '\r\n\r\n', 'utf8'),
        file.content,
        Buffer.from('\r\n', 'utf8')
    ];
    if (metadata && Object.keys(metadata).length) {
        parts.push(Buffer.from('--' + boundary + '\r\n'
            + 'Content-Disposition: form-data; name="metadata"\r\n'
            + 'Content-Type: application/json\r\n\r\n'
            + JSON.stringify(metadata) + '\r\n', 'utf8'));
    }
    parts.push(Buffer.from('--' + boundary + '--\r\n', 'utf8'));
    return { body: Buffer.concat(parts), contentType: 'multipart/form-data; boundary=' + boundary };
};

/**
 * Check an optional text input against a maximum length.
 * @param {object} context
 * @param {*} value
 * @param {number} max
 * @param {string} label
 * @returns {string|undefined}
 */
const optionalText = (context, value, max, label) => {

    if (value === undefined || value === null || value === '') {
        return undefined;
    }
    const text = String(value);
    if (text.length > max) {
        throw new context.CancelError(label + ' must have at most ' + max + ' characters.');
    }
    return text;
};

module.exports = {

    multipartBody,
    mediaType,

    async receive(context) {

        const { fileId, documentId, documentType, note, category, folder, register } = context.messages.in.content;

        if (!fileId) {
            throw new context.CancelError('File is required!');
        }

        const id = documentId ? String(documentId).trim() : crypto.randomUUID();
        if (!GUID_PATTERN.test(id)) {
            throw new context.CancelError('Document ID must be a GUID such as 07b94406-666b-4b3a-acdc-c8e783dcd7cd.');
        }

        const metadata = {};
        const type = optionalText(context, documentType, 30, 'Document Type');
        const noteText = optionalText(context, note, 255, 'Note');
        const filing = {
            category: optionalText(context, category, 30, 'Category'),
            folder: optionalText(context, folder, 30, 'Folder'),
            register: optionalText(context, register, 30, 'Register')
        };
        const filingCount = Object.values(filing).filter(Boolean).length;
        if (filingCount !== 0 && filingCount !== 3) {
            throw new context.CancelError('Give Category, Folder and Register together, or none of them.');
        }
        if (type) {
            metadata.document_type = type;
        }
        if (noteText) {
            metadata.note = noteText;
        }
        if (filingCount === 3) {
            Object.assign(metadata, filing);
        }

        const fileInfo = await context.getFileInfo(fileId);
        const fileName = (fileInfo && fileInfo.filename) || 'document.pdf';
        if (/\.zip$/i.test(fileName) || /zip/i.test((fileInfo && fileInfo.contentType) || '')) {
            throw new context.CancelError('DATEV does not accept ZIP files. Upload each document as its own file.');
        }
        if (fileInfo && fileInfo.length > MAX_FILE_BYTES) {
            throw new context.CancelError('The file is larger than 20 MB, the maximum DATEV accepts for one document.');
        }
        const content = Buffer.from(await context.loadFile(fileId));
        if (content.length > MAX_FILE_BYTES) {
            throw new context.CancelError('The file is larger than 20 MB, the maximum DATEV accepts for one document.');
        }

        const { body, contentType } = multipartBody({
            name: fileName,
            content,
            contentType: mediaType(fileName, fileInfo && fileInfo.contentType)
        }, metadata);

        const { clientId } = lib.clientIdentity(context);
        let data;
        try {
            ({ data } = await lib.apiRequest(context, {
                api: 'documents',
                method: 'PUT',
                path: '/clients/' + clientId + '/documents/' + encodeURIComponent(id),
                headers: { 'Content-Type': contentType },
                data: body,
                maxBodyLength: body.length + 1024
            }));
        } catch (err) {
            if (err.status === 409) {
                throw new context.CancelError('A document with the ID ' + id + ' already exists in Belege online: '
                    + 'it was transferred before. ' + err.message);
            }
            throw err;
        }

        return context.sendJson({
            id: (data && data.id) || id,
            document_type: data && data.document_type,
            note: data && data.note,
            files: (data && data.files) || []
        }, 'out');
    }
};
