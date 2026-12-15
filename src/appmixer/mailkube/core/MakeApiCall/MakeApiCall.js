'use strict';

const lib = require('../../lib');

// lib.authHeaders sets these: a user value would leak no secret, but must not replace them.
const RESERVED_HEADERS = ['authorization', 'user-agent'];

module.exports = {

    async receive(context) {

        const { url, method, headers, parameters, body } = context.messages.in.content;

        if (!url) {
            throw new context.CancelError('API Endpoint Path is required!');
        }
        if (!method) {
            throw new context.CancelError('HTTP Method is required!');
        }

        // The account's API key is attached to every request, so the target is pinned
        // to the Mailkube API origin.
        const targetUrl = lib.resolveApiUrl(context, url);

        const userHeaders = Object.fromEntries(Object.entries(lib.kvToObject(context, headers, 'Request Headers'))
            .filter(([key]) => !RESERVED_HEADERS.includes(key.toLowerCase())));

        const response = await lib.request(context, {
            method,
            url: targetUrl,
            headers: userHeaders,
            params: lib.kvToObject(context, parameters, 'Query Parameters'),
            data: lib.parseJsonInput(context, body, 'Request Body')
        });

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers,
            body: response.data
        }, 'out');
    }
};
