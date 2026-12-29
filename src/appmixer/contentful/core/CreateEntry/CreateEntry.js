'use strict';

const lib = require('../../lib');

// POST /spaces/{space_id}/environments/{environment_id}/entries
// with the content type in X-Contentful-Content-Type. The entry is created as a draft.
module.exports = {

    async receive(context) {

        const { environmentId, contentTypeId, locale, fields } = context.messages.in.content;
        const envId = lib.environmentId(context, environmentId);
        const typeId = lib.requireId(context, contentTypeId, 'Content Type');
        if (fields === undefined || fields === null || fields === '') {
            throw new context.CancelError('Fields is required!');
        }
        const localeCode = await lib.resolveLocale(context, envId, locale);

        const { data } = await lib.request(context, {
            method: 'POST',
            path: '/environments/' + envId + '/entries',
            headers: { 'X-Contentful-Content-Type': typeId },
            data: { fields: lib.localizeFields(context, fields, localeCode) }
        });
        return context.sendJson(lib.toEntry(data), 'out');
    }
};
