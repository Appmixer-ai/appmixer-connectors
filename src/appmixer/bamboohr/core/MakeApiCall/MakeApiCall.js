'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { url, method = 'GET', headers, parameters, body } = context.messages.in.content;

        if (!url) {
            throw new context.CancelError('API Endpoint Path is required!');
        }

        // Only the company's own BambooHR host, before any request leaves.
        const targetUrl = lib.resolveApiUrl(context, url);
        const userHeaders = lib.kvToObject(headers);
        // The access token is set by lib.request; a mapped Authorization header must not replace it.
        for (const key of Object.keys(userHeaders)) {
            if (key.toLowerCase() === 'authorization') {
                delete userHeaders[key];
            }
        }
        const params = lib.kvToObject(parameters);

        let data;
        if (body !== undefined && body !== null && body !== '' && method !== 'GET') {
            data = lib.parseJsonInput(context, body, 'Request Body');
        }

        let response;
        try {
            response = await lib.request(
                context,
                { method, url: targetUrl, headers: userHeaders, params, data },
                { maxRetries: 0 }
            );
        } catch (err) {
            // Pass the API's error answer through when there is one.
            if (err.response) {
                return context.sendJson({
                    statusCode: err.response.status,
                    headers: err.response.headers || {},
                    body: err.response.data
                }, 'out');
            }
            throw err;
        }

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers || {},
            body: response.data
        }, 'out');
    }
};
