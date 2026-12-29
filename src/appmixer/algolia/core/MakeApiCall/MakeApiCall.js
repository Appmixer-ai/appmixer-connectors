'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { url, method, headers, parameters, body } = context.messages.in.content;

        if (!url) {
            throw new context.CancelError('API Endpoint Path is required!');
        }
        if (!method) {
            throw new context.CancelError('HTTP Method is required!');
        }

        // The API key is attached to every request, so the target is pinned to the application's
        // API host. lib.apiRequest then sends the path to that host (and to its fallback hosts
        // when it is unreachable), never to a host taken from the input.
        const target = new URL(lib.resolveApiUrl(context, url));

        const response = await lib.apiRequest(context, {
            method,
            path: target.pathname + target.search,
            headers: lib.kvToObject(headers),
            params: lib.kvToObject(parameters),
            data: body ? lib.parseJsonInput(context, body, 'Request Body') : undefined
        });

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers,
            body: response.data
        }, 'out');
    }
};
