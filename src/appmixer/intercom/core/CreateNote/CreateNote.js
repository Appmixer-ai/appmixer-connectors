'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { contactId, body, adminId } = context.messages.in.content;

        if (!contactId) {
            throw new context.CancelError('Contact ID is required!');
        }
        if (!body) {
            throw new context.CancelError('Body is required!');
        }

        const requestBody = { body };
        if (adminId) {
            requestBody.admin_id = String(adminId);
        }

        // https://developers.intercom.com/docs/references/rest-api/api.intercom.io/contacts/createnote
        const data = await lib.apiRequest(context, {
            method: 'POST',
            path: `/contacts/${encodeURIComponent(contactId)}/notes`,
            data: requestBody
        });

        return context.sendJson(data, 'out');
    }
};
