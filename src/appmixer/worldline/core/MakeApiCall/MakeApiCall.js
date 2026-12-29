'use strict';

const lib = require('../../lib');

// Headers the connector sets itself; the signature covers Date and Content-Type.
const RESERVED_HEADERS = ['authorization', 'date', 'content-type', 'host', 'content-length'];

module.exports = {

    async receive(context) {

        const { url, method, headers, parameters, body } = context.messages.in.content;

        if (!url) {
            throw new context.CancelError('API Endpoint Path is required!');
        }
        if (!method) {
            throw new context.CancelError('HTTP Method is required!');
        }

        // The request is signed with the account's API key, so the target is pinned to the
        // Worldline host of the account's environment.
        const { path } = lib.resolveApiUrl(context, url);

        const verb = method.toUpperCase();
        const data = lib.parseJsonInput(context, body, 'Request Body');
        if (data !== undefined && verb !== 'POST' && verb !== 'PUT') {
            throw new context.CancelError('A Request Body can be sent with POST and PUT only.');
        }

        const extraHeaders = {};
        Object.entries(lib.kvToObject(headers)).forEach(([key, value]) => {
            if (!RESERVED_HEADERS.includes(key.toLowerCase())) {
                extraHeaders[key] = String(value);
            }
        });

        const response = await lib.apiRequest(context, {
            method: verb,
            fullPath: path,
            params: lib.kvToObject(parameters),
            data,
            headers: extraHeaders
        });

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers,
            body: response.data
        }, 'out');
    }
};
