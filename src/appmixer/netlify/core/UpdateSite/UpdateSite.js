'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { siteId, name, customDomain, notificationEmail } = context.messages.in.content;

        if (!siteId) {
            throw new context.CancelError('Site is required!');
        }

        const data = {};
        if (name) {
            data.name = name;
        }
        if (customDomain) {
            data.custom_domain = customDomain;
        }
        if (notificationEmail) {
            data.notification_email = notificationEmail;
        }
        if (!Object.keys(data).length) {
            throw new context.CancelError('Set at least one field to update.');
        }

        await lib.request(context, { method: 'PATCH', path: '/sites/' + lib.encodeId(siteId), data });
        return context.sendJson({}, 'out');
    }
};
