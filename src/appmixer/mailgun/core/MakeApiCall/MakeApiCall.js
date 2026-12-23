'use strict';

const lib = require('../../lib');

const hasHeader = (headers, name) => Object.keys(headers).find(key => key.toLowerCase() === name);

module.exports = {

    async receive(context) {

        const { url, method, headers, parameters, body } = context.messages.in.content;

        if (!url) {
            throw new context.CancelError('API Endpoint Path is required!');
        }
        if (!method) {
            throw new context.CancelError('HTTP Method is required!');
        }

        // The account's key is attached to every request below, so the target has to be pinned to
        // the API origin of the account's region. Without this an absolute URL pointing at a
        // third-party host would leak the key.
        const targetUrl = lib.resolveApiUrl(context, url);
        const userHeaders = lib.kvToObject(headers);
        const requestOptions = {
            method,
            url: targetUrl,
            headers: { 'Accept': 'application/json', ...userHeaders, ...lib.authHeaders(context) }
        };

        const params = lib.kvToObject(parameters);
        if (Object.keys(params).length > 0) {
            requestOptions.params = params;
        }

        const data = lib.parseJsonInput(context, body, 'Request Body');
        if (data !== undefined) {
            const contentTypeHeader = hasHeader(userHeaders, 'content-type');
            const contentType = contentTypeHeader ? String(userHeaders[contentTypeHeader]).toLowerCase() : '';
            if (contentType.includes('json') || typeof data !== 'object' || data === null || Array.isArray(data)) {
                // A JSON body on request (the suppression imports take one).
                requestOptions.data = data;
            } else if (contentType.includes('x-www-form-urlencoded')) {
                requestOptions.data = lib.buildUrlEncoded(data);
            } else {
                // Mailgun takes form data on its write endpoints: the JSON object becomes the form
                // fields, an array value repeats the field.
                const multipart = lib.buildMultipart(data);
                requestOptions.data = multipart.body;
                if (contentTypeHeader) {
                    delete requestOptions.headers[contentTypeHeader];
                }
                requestOptions.headers['Content-Type'] = multipart.contentType;
            }
        }

        const response = await context.httpRequest(requestOptions);

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers,
            body: response.data
        }, 'out');
    }
};
