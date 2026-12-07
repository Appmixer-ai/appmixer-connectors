'use strict';

const lib = require('../../lib');

// GET /spaces/{space_id}/environments/{environment_id}/content_types/{content_type_id}
module.exports = {

    async receive(context) {

        const { environmentId, contentTypeId } = context.messages.in.content;
        if (!contentTypeId) {
            throw new context.CancelError('Content Type is required!');
        }
        const envId = lib.environmentId(context, environmentId);
        const id = lib.requireId(context, contentTypeId, 'Content Type');

        const { data } = await lib.request(context, {
            method: 'GET',
            path: '/environments/' + envId + '/content_types/' + id
        });
        return context.sendJson(lib.toContentType(data), 'out');
    }
};
