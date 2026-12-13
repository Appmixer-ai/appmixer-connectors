'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { assetId } = context.messages.in.content;
        if (!assetId) {
            throw new context.CancelError('Asset ID is required!');
        }
        const { data } = await lib.apiRequest(context, { path: '/resources/' + encodeURIComponent(assetId) });
        return context.sendJson(lib.toAsset(data), 'out');
    }
};
