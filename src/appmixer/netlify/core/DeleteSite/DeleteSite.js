'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { siteId } = context.messages.in.content;

        if (!siteId) {
            throw new context.CancelError('Site is required!');
        }

        await lib.request(context, { method: 'DELETE', path: '/sites/' + lib.encodeId(siteId) });
        return context.sendJson({}, 'out');
    }
};
