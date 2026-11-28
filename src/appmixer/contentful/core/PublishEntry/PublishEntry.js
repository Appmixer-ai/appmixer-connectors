'use strict';

const lib = require('../../lib');

// PUT /spaces/{space_id}/environments/{environment_id}/entries/{entry_id}/published
// with the current version of the entry (read first) in X-Contentful-Version.
module.exports = {

    async receive(context) {

        const { environmentId, entryId } = context.messages.in.content;
        if (!entryId) {
            throw new context.CancelError('Entry ID is required!');
        }
        const envId = lib.environmentId(context, environmentId);
        const id = lib.requireId(context, entryId, 'Entry ID');

        const entry = await lib.publishEntity(context, envId, 'entries', id);
        return context.sendJson(lib.toEntry(entry), 'out');
    }
};
