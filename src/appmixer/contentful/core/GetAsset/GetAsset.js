'use strict';

const lib = require('../../lib');

// GET /spaces/{space_id}/environments/{environment_id}/assets/{asset_id}
module.exports = {

    async receive(context) {

        const { environmentId, assetId, locale } = context.messages.in.content;
        if (!assetId) {
            throw new context.CancelError('Asset ID is required!');
        }
        const envId = lib.environmentId(context, environmentId);
        const id = lib.requireId(context, assetId, 'Asset ID');
        const localeCode = locale ? lib.requireId(context, locale, 'Locale') : undefined;

        const asset = await lib.getEntity(context, envId, 'assets', id);
        return context.sendJson(lib.toAsset(asset, localeCode), 'out');
    }
};
