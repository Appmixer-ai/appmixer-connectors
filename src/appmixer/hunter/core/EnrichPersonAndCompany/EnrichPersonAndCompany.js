'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { email } = context.messages.in.content;
        if (!email) {
            throw new context.CancelError('Email is required!');
        }

        let body;
        try {
            body = await lib.request(context, { path: '/combined/find', params: { email } });
        } catch (error) {
            // 404: Hunter has no information about the email address.
            if (error.status === 404) {
                return context.sendJson({ email }, 'notFound');
            }
            throw error;
        }
        const data = body.data || {};
        return context.sendJson({ person: data.person || {}, company: data.company || {} }, 'out');
    }
};
