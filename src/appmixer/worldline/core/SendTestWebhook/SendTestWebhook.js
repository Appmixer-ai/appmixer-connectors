'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { useBuiltInEndpoint, url } = context.messages.in.content;

        const target = useBuiltInEndpoint === true ? lib.webhookEndpointUrl(context) : (url || '');

        await lib.apiRequest(context, {
            method: 'POST',
            path: '/webhooks/sendtest',
            data: target ? { url: target } : {}
        });

        return context.sendJson({ url: target }, 'out');
    }
};
