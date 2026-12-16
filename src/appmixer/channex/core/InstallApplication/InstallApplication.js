'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { propertyId, applicationCode } = context.messages.in.content;
        if (!propertyId) {
            throw new context.CancelError('Property is required!');
        }
        if (!applicationCode) {
            throw new context.CancelError('Application is required!');
        }
        const { data } = await lib.apiRequest(context, {
            method: 'POST',
            path: '/applications/install',
            data: { application_installation: { property_id: propertyId, application_code: applicationCode } }
        });
        return context.sendJson(lib.flatten(data.data), 'out');
    }
};
