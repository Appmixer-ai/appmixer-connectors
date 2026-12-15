'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { contactId, tagId } = context.messages.in.content;

        if (!contactId) {
            throw new context.CancelError('Contact ID is required!');
        }
        if (!tagId) {
            throw new context.CancelError('Tag ID is required!');
        }

        // https://developers.intercom.com/docs/references/rest-api/api.intercom.io/tags/attachtagtocontact
        const data = await lib.apiRequest(context, {
            method: 'POST',
            path: `/contacts/${encodeURIComponent(contactId)}/tags`,
            data: { id: String(tagId) }
        });

        return context.sendJson(data, 'out');
    }
};
