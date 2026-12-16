'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const input = context.messages.in.content;
        const id = lib.requireId(context, input.personId, 'Person ID');

        // PATCH semantics: only the fields that are set are sent.
        const body = lib.compact({
            email: lib.isEmpty(input.email) ? undefined : String(input.email).trim(),
            first_name: input.firstName,
            last_name: input.lastName,
            preferred_name: input.preferredName,
            gender: input.gender,
            language_code: input.languageCode,
            custom_attributes: lib.toCustomAttributes(context, input.customAttributes)
        });
        if (!Object.keys(body).length) {
            throw new context.CancelError('Set at least one field to update.');
        }

        await lib.request(context, { method: 'PATCH', path: '/v2/persons/' + id, data: body });
        return context.sendJson({}, 'out');
    }
};
