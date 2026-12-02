'use strict';

const lib = require('../../lib');

// DELETE /spaces/{space_id}/environments/{environment_id}/entries/{entry_id}/published
module.exports = {

    async receive(context) {

        const { environmentId, entryId } = context.messages.in.content;
        if (!entryId) {
            throw new context.CancelError('Entry ID is required!');
        }
        const envId = lib.environmentId(context, environmentId);
        const id = lib.requireId(context, entryId, 'Entry ID');

        const entry = await lib.unpublishEntity(context, envId, 'entries', id);
        return context.sendJson(lib.toEntry(entry), 'out');
    }
};
