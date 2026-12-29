'use strict';

const lib = require('../../lib');

// PUT /spaces/{space_id}/environments/{environment_id}/assets/{asset_id}/published
// with the current version of the asset (read first) in X-Contentful-Version.
module.exports = {

    async receive(context) {

        const { environmentId, assetId } = context.messages.in.content;
        if (!assetId) {
            throw new context.CancelError('Asset ID is required!');
        }
        const envId = lib.environmentId(context, environmentId);
        const id = lib.requireId(context, assetId, 'Asset ID');

        const asset = await lib.publishEntity(context, envId, 'assets', id);
        return context.sendJson(lib.toAsset(asset), 'out');
    }
};
