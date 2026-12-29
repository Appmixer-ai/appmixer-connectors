'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const {
            fileId, fileUrl, resourceType, publicId, assetFolder, displayName, tags, uploadPreset
        } = context.messages.in.content;

        if (!fileId && !fileUrl) {
            throw new context.CancelError('File or File URL is required!');
        }

        let file;
        if (fileId) {
            // A file is sent as a base64 data URI (the Upload API accepts one of ~60 MB).
            const info = await context.getFileInfo(fileId);
            if (info && info.length > lib.MAX_DATA_URI_FILE_BYTES) {
                throw new context.CancelError('The file is larger than 45 MB. Upload it from a public URL (File URL) instead.');
            }
            const content = await context.loadFile(fileId);
            const mimeType = (info && info.contentType) || 'application/octet-stream';
            file = 'data:' + mimeType + ';base64,' + Buffer.from(content).toString('base64');
        } else {
            if (!/^https?:\/\//i.test(String(fileUrl).trim())) {
                throw new context.CancelError('File URL must be an http:// or https:// URL.');
            }
            file = String(fileUrl).trim();
        }

        // Upload API: POST /:resource_type/upload, Basic auth, form fields.
        // https://cloudinary.com/documentation/image_upload_api_reference_upload
        const type = resourceType || 'auto';
        if (!['auto', 'image', 'video', 'raw'].includes(type)) {
            throw new context.CancelError('Resource Type must be auto, image, video or raw.');
        }
        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: '/' + type + '/upload',
            form: {
                file,
                public_id: publicId,
                asset_folder: assetFolder,
                display_name: displayName,
                tags,
                upload_preset: uploadPreset
            }
        });
        return context.sendJson(lib.toAsset(data), 'out');
    }
};
