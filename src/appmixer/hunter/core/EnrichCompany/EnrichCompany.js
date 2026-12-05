'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { domain } = context.messages.in.content;
        if (!domain) {
            throw new context.CancelError('Domain is required!');
        }

        let body;
        try {
            body = await lib.request(context, { path: '/companies/find', params: { domain } });
        } catch (error) {
            // 404: Hunter has no information about the domain.
            if (error.status === 404) {
                return context.sendJson({ domain }, 'notFound');
            }
            throw error;
        }
        return context.sendJson(body.data, 'out');
    }
};
