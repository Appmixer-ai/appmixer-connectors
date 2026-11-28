'use strict';

const lib = require('../../lib');

// PUT /spaces/{space_id}/environments/{environment_id}/entries/{entry_id}
// A PUT replaces all fields, so the entry is read first and the given fields are merged into it
// for one locale. The current version goes into X-Contentful-Version; Contentful answers 409 when
// the entry changed in between.
module.exports = {

    async receive(context) {

        const { environmentId, entryId, locale, fields } = context.messages.in.content;
        const envId = lib.environmentId(context, environmentId);
        const id = lib.requireId(context, entryId, 'Entry ID');
        if (fields === undefined || fields === null || fields === '') {
            throw new context.CancelError('Fields is required!');
        }
        const localeCode = await lib.resolveLocale(context, envId, locale);
        const changes = lib.localizeFields(context, fields, localeCode);

        const current = await lib.getEntity(context, envId, 'entries', id);
        const merged = { ...(current.fields || {}) };
        for (const [fieldId, value] of Object.entries(changes)) {
            const localized = { ...(merged[fieldId] || {}) };
            if (value[localeCode] === null) {
                delete localized[localeCode];
            } else {
                localized[localeCode] = value[localeCode];
            }
            if (Object.keys(localized).length) {
                merged[fieldId] = localized;
            } else {
                delete merged[fieldId];
            }
        }

        const data = { fields: merged };
        if (current.metadata) {
            data.metadata = current.metadata;
        }
        await lib.request(context, {
            method: 'PUT',
            path: '/environments/' + envId + '/entries/' + id,
            headers: { 'X-Contentful-Version': String(current.sys.version) },
            data
        });
        return context.sendJson({}, 'out');
    }
};
