'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { accessMethodId } = context.messages.in.content;

        if (!accessMethodId) {
            throw new context.CancelError('Access Method ID is required!');
        }

        const body = await lib.request(context, '/access_methods/get', lib.compact({
            access_method_id: accessMethodId
        }));

        return context.sendJson(body.access_method, 'out');
    }
};
