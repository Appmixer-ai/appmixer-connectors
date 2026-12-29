'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { accessMethodId } = context.messages.in.content;

        if (!accessMethodId) {
            throw new context.CancelError('Access Method ID is required!');
        }

        await lib.request(context, '/access_methods/delete', { access_method_id: accessMethodId });

        return context.sendJson({}, 'out');
    }
};
