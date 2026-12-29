'use strict';

const lib = require('../../lib');

// An "upload" notification carries the uploaded asset at the top level
// (https://cloudinary.com/documentation/notifications). One message per upload (asset ID + version).
const toEvents = (payload, properties) => {

    if (!payload.asset_id || !lib.matchesTriggerFilter(payload, properties)) {
        return [];
    }
    return [{ key: payload.asset_id + ':' + payload.version, item: lib.toAsset(payload) }];
};

module.exports = {

    ...lib.webhookTrigger('upload', toEvents),

    // Flow Test Mode: the newest asset matching the trigger's filters, read with the search API and
    // mapped with the same lib.toAsset as a notification. Read-only, no state.
    async test(context) {

        const { resourceType, folder } = context.properties;
        const [asset] = await lib.searchAssets(context, {
            expression: lib.assetExpression({ resourceType, assetFolder: folder }),
            maxResults: 1
        });
        if (!asset) {
            throw new context.CancelError('No asset matches the trigger\'s filters yet. Upload one to see an example.');
        }
        return context.sendJson(asset, 'out');
    }
};
