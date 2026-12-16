'use strict';

const lib = require('../../lib');

// DELETE /spaces/{space_id}/environments/{environment_id}/assets/{asset_id}
// Contentful refuses to delete a published asset, so a published one is unpublished first.
module.exports = {

    async receive(context) {

        const { environmentId, assetId } = context.messages.in.content;
        if (!assetId) {
            throw new context.CancelError('Asset ID is required!');
        }
        const envId = lib.environmentId(context, environmentId);
        const id = lib.requireId(context, assetId, 'Asset ID');

        await lib.deleteEntity(context, envId, 'assets', id);
        return context.sendJson({}, 'out');
    }
};
