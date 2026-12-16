'use strict';

const lib = require('../../lib');

// Assets are created in three steps:
// 1. POST /spaces/{space_id}/environments/{environment_id}/assets with the file URL (upload),
// 2. PUT .../assets/{asset_id}/files/{locale}/process, Contentful then downloads the file,
// 3. the asset gets fields.file.{locale}.url when the processing is done.
// The component waits for step 3 for up to 30 seconds, so Publish Asset can follow it directly.
const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 30000;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const isProcessed = (asset, locale) => {
    const file = asset && asset.fields && asset.fields.file && asset.fields.file[locale];
    return !!(file && file.url);
};

module.exports = {

    async receive(context) {

        const { environmentId, locale, title, description, fileUrl, fileName, mimeType } = context.messages.in.content;
        const envId = lib.environmentId(context, environmentId);
        if (!title) {
            throw new context.CancelError('Title is required!');
        }
        if (!fileUrl) {
            throw new context.CancelError('File URL is required!');
        }
        if (!mimeType) {
            throw new context.CancelError('MIME Type is required!');
        }
        let parsedUrl;
        try {
            parsedUrl = new URL(String(fileUrl).trim());
        } catch (err) {
            throw new context.CancelError('File URL must be a full http(s) URL.');
        }
        if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
            throw new context.CancelError('File URL must be a full http(s) URL.');
        }
        const name = fileName || decodeURIComponent(parsedUrl.pathname.split('/').filter(Boolean).pop() || '') || 'file';
        const localeCode = await lib.resolveLocale(context, envId, locale);

        const fields = {
            title: { [localeCode]: title },
            file: { [localeCode]: { contentType: mimeType, fileName: name, upload: parsedUrl.toString() } }
        };
        if (description) {
            fields.description = { [localeCode]: description };
        }

        const { data: created } = await lib.request(context, {
            method: 'POST',
            path: '/environments/' + envId + '/assets',
            data: { fields }
        });
        const assetId = created.sys.id;

        await lib.request(context, {
            method: 'PUT',
            path: '/environments/' + envId + '/assets/' + assetId + '/files/' + localeCode + '/process',
            headers: { 'X-Contentful-Version': String(created.sys.version) }
        });

        let asset = created;
        const deadline = Date.now() + POLL_TIMEOUT_MS;
        while (Date.now() < deadline) {
            await sleep(POLL_INTERVAL_MS);
            asset = await lib.getEntity(context, envId, 'assets', assetId);
            if (isProcessed(asset, localeCode)) {
                break;
            }
        }
        if (!isProcessed(asset, localeCode)) {
            await context.log({ step: 'The file is still being processed; the asset has no URL yet.', assetId });
        }
        return context.sendJson(lib.toAsset(asset, localeCode), 'out');
    }
};
