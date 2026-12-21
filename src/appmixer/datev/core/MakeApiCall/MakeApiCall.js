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

        // The access token is attached to the request, so the target is pinned to the DATEV API
        // hosts the connector uses.
        const targetUrl = lib.resolveApiUrl(context, url);

        const requestOptions = {
            method,
            url: targetUrl,
            headers: {
                'Accept': 'application/json',
                ...lib.kvToObject(headers),
                ...lib.authHeaders(context)
            }
        };

        const params = lib.kvToObject(parameters);
        if (Object.keys(params).length > 0) {
            requestOptions.params = params;
        }

        if (body) {
            requestOptions.data = lib.parseJsonInput(context, body, 'Request Body');
        }

        const response = await context.httpRequest(requestOptions);

        // accounting:dataexchange answers NDJSON: hand it over parsed.
        const contentType = String((response.headers && response.headers['content-type']) || '');
        const data = /ndjson/i.test(contentType) ? lib.parseNdjson(response.data) : response.data;

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers,
            body: data
        }, 'out');
    }
};
