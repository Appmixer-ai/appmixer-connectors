'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { resourceType, fromPublicId, toPublicId, deliveryType, overwrite } = context.messages.in.content;
        if (!resourceType) {
            throw new context.CancelError('Resource Type is required!');
        }
        if (!['image', 'video', 'raw'].includes(resourceType)) {
            throw new context.CancelError('Resource Type must be image, video or raw.');
        }
        if (!fromPublicId) {
            throw new context.CancelError('Public ID is required!');
        }
        if (!toPublicId) {
            throw new context.CancelError('New Public ID is required!');
        }

        // Upload API: POST /:resource_type/rename
        // https://cloudinary.com/documentation/image_upload_api_reference_rename_public_id
        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: '/' + resourceType + '/rename',
            form: {
                from_public_id: fromPublicId,
                to_public_id: toPublicId,
                type: deliveryType || 'upload',
                overwrite: overwrite ? 'true' : undefined
            }
        });
        return context.sendJson(lib.toAsset(data), 'out');
    }
};
