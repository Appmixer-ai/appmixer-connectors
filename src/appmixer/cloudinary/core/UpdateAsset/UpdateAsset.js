'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { assetId, displayName, assetFolder, tags, contextMetadata } = context.messages.in.content;
        if (!assetId) {
            throw new context.CancelError('Asset ID is required!');
        }

        const form = {
            display_name: displayName,
            asset_folder: assetFolder,
            tags,
            context: contextMetadata
        };
        if (Object.values(form).every(value => value === undefined || value === null || value === '')) {
            throw new context.CancelError('Fill in at least one field to update.');
        }

        // Admin API: PUT /resources/:asset_id
        // https://cloudinary.com/documentation/admin_api_resources_update_details_of_an_existing_resource_by_asset_id
        await lib.apiRequest(context, {
            method: 'PUT',
            path: '/resources/' + encodeURIComponent(assetId),
            form
        });
        return context.sendJson({}, 'out');
    }
};
