'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const input = context.messages.in.content;
        if (!input.email) {
            throw new context.CancelError('Email is required!');
        }

        const body = await lib.request(context, {
            method: 'POST',
            path: '/leads',
            data: lib.leadAttributes(input)
        });
        return context.sendJson(body.data, 'out');
    }
};
