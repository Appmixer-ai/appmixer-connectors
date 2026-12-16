'use strict';

const lib = require('../../lib');

// A "delete" notification lists the deleted assets in "resources" (one entry per asset of a bulk
// delete); https://cloudinary.com/documentation/notifications ("Delete an asset").
const toEvents = (payload, properties) => {

    const deletedAt = payload.notification_context && payload.notification_context.triggered_at;
    return (Array.isArray(payload.resources) ? payload.resources : [])
        .filter(resource => resource && resource.asset_id && lib.matchesTriggerFilter(resource, properties))
        .map(resource => ({
            key: resource.asset_id + ':' + (resource.version || deletedAt),
            item: {
                asset_id: resource.asset_id,
                public_id: resource.public_id,
                display_name: resource.display_name,
                asset_folder: resource.asset_folder,
                resource_type: resource.resource_type,
                type: resource.type,
                version: resource.version,
                deleted_at: deletedAt
            }
        }));
};

module.exports = {

    ...lib.webhookTrigger('delete', toEvents),

    async test(context) {

        throw new context.CancelError('Cloudinary has no API to read past deletions as notifications. Start the flow and delete an asset to see a real event.');
    }
};
