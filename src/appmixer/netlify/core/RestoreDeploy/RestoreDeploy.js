'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { siteId, deployId } = context.messages.in.content;

        if (!siteId) {
            throw new context.CancelError('Site is required!');
        }
        if (!deployId) {
            throw new context.CancelError('Deploy ID is required!');
        }

        const deploy = await lib.request(context, {
            method: 'POST',
            path: '/sites/' + lib.encodeId(siteId) + '/deploys/' + lib.encodeId(deployId) + '/restore'
        });
        return context.sendJson(deploy, 'out');
    }
};
