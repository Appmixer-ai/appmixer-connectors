'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { assetId } = context.messages.in.content;
        if (!assetId) {
            throw new context.CancelError('Asset ID is required!');
        }

        // Admin API: DELETE /resources with asset_ids[]. Cloudinary answers 200 with
        // { deleted: { <id>: 'deleted' | 'not_found' } }, so a missing asset is reported here.
        // https://cloudinary.com/documentation/admin_api_resources_delete_resources_by_asset_id
        const { data } = await lib.apiRequest(context, {
            method: 'DELETE',
            path: '/resources?' + lib.toForm({ asset_ids: [assetId] })
        });
        const results = Object.values((data && data.deleted) || {});
        if (results.includes('not_found')) {
            throw new context.CancelError('Asset ' + assetId + ' was not found.');
        }
        return context.sendJson({}, 'out');
    }
};
