'use strict';

const lib = require('../../lib');

// DELETE /spaces/{space_id}/environments/{environment_id}/entries/{entry_id}
// Contentful refuses to delete a published entry, so a published one is unpublished first.
module.exports = {

    async receive(context) {

        const { environmentId, entryId } = context.messages.in.content;
        if (!entryId) {
            throw new context.CancelError('Entry ID is required!');
        }
        const envId = lib.environmentId(context, environmentId);
        const id = lib.requireId(context, entryId, 'Entry ID');

        await lib.deleteEntity(context, envId, 'entries', id);
        return context.sendJson({}, 'out');
    }
};
