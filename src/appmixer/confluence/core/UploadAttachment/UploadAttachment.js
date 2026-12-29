'use strict';

const crypto = require('crypto');
const lib = require('../../lib');

// A filename goes into a quoted multipart header: drop what would break out of it.
const safeFilename = (name) => String(name || 'file').replace(/["\r\n]/g, '_');

module.exports = {

    async receive(context) {

        const { pageId, fileId, comment, minorEdit = false } = context.messages.in.content;

        if (!pageId) {
            throw new context.CancelError('Page ID is required!');
        }
        if (!fileId) {
            throw new context.CancelError('File is required!');
        }

        const fileInfo = await context.getFileInfo(fileId);
        const content = await context.loadFile(fileId);
        const boundary = `----AppmixerConfluence${crypto.randomBytes(12).toString('hex')}`;

        const parts = [
            Buffer.from(
                `--${boundary}\r\n` +
                `Content-Disposition: form-data; name="file"; filename="${safeFilename(fileInfo.filename)}"\r\n` +
                `Content-Type: ${fileInfo.contentType || 'application/octet-stream'}\r\n\r\n`
            ),
            Buffer.isBuffer(content) ? content : Buffer.from(content),
            Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="minorEdit"\r\n\r\n${minorEdit ? 'true' : 'false'}\r\n`)
        ];
        if (comment) {
            parts.push(Buffer.from(
                `--${boundary}\r\nContent-Disposition: form-data; name="comment"\r\n` +
                `Content-Type: text/plain; charset=utf-8\r\n\r\n${comment}\r\n`
            ));
        }
        parts.push(Buffer.from(`--${boundary}--\r\n`));

        // Attachments can only be uploaded through the v1 API; the X-Atlassian-Token header is required.
        // https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-content---attachments/#api-wiki-rest-api-content-id-child-attachment-post
        const { data } = await lib.request(context, {
            method: 'POST',
            url: lib.v1Url(context, `/content/${encodeURIComponent(pageId)}/child/attachment`),
            headers: {
                'X-Atlassian-Token': 'nocheck',
                'Content-Type': `multipart/form-data; boundary=${boundary}`
            },
            data: Buffer.concat(parts)
        });

        const attachment = ((data && data.results) || [])[0];
        if (!attachment) {
            throw new context.CancelError('Confluence did not return the uploaded attachment.');
        }
        const base = lib.links(data).base;
        const attachmentLinks = lib.links(attachment);
        const extensions = attachment.extensions || {};

        return context.sendJson({
            id: attachment.id,
            title: attachment.title,
            type: attachment.type,
            status: attachment.status,
            mediaType: extensions.mediaType,
            fileSize: extensions.fileSize,
            comment: extensions.comment,
            pageId: String(pageId),
            downloadUrl: base && attachmentLinks.download ? base + attachmentLinks.download : undefined,
            webUrl: base && attachmentLinks.webui ? base + attachmentLinks.webui : undefined
        }, 'out');
    }
};
