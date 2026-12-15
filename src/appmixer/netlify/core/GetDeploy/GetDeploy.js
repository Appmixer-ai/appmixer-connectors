'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { deployId } = context.messages.in.content;

        if (!deployId) {
            throw new context.CancelError('Deploy ID is required!');
        }

        const deploy = await lib.request(context, { path: '/deploys/' + lib.encodeId(deployId) });
        return context.sendJson(deploy, 'out');
    }
};
