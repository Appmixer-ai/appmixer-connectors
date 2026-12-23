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

        // The tokens are attached to every request below, so the target has to be pinned to the
        // Postmark API origin. Without this an absolute URL pointing at another host would leak them.
        const targetUrl = lib.resolveApiUrl(context, url);

        const requestOptions = {
            method,
            url: targetUrl,
            headers: {
                'Content-Type': 'application/json',
                ...lib.kvToObject(headers),
                ...lib.authHeaders(context, { withAccountToken: true })
            }
        };

        const params = lib.kvToObject(parameters);
        if (Object.keys(params).length > 0) {
            requestOptions.params = params;
        }

        if (body) {
            requestOptions.data = lib.parseJsonInput(context, body, 'Request Body');
        }

        let response;
        try {
            response = await context.httpRequest(requestOptions);
        } catch (error) {
            throw lib.normalizeError(context, error);
        }

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers,
            body: response.data
        }, 'out');
    }
};
