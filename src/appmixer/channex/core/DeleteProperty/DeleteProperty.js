'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { propertyId, force } = context.messages.in.content;
        if (!propertyId) {
            throw new context.CancelError('Property is required!');
        }
        await lib.apiRequest(context, {
            method: 'DELETE',
            path: '/properties/' + encodeURIComponent(propertyId),
            params: force ? { force: true } : undefined
        });
        return context.sendJson({}, 'out');
    }
};
