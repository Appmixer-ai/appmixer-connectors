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

        // The account's access token is attached to every request below, so the target has to
        // be pinned to the CatalystOne API origin. Without this an absolute URL pointing at a
        // third-party host would leak the token.
        const targetUrl = lib.resolveApiUrl(context, url);

        const target = new URL(targetUrl);
        const params = lib.kvToObject(parameters);
        Object.keys(params).forEach(key => {
            const value = params[key];
            if (value !== undefined && value !== null) {
                target.searchParams.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
            }
        });

        const response = await lib.request(context, {
            method,
            url: target.toString(),
            headers: lib.kvToObject(headers),
            data: body ? lib.parseJsonInput(context, body, 'Request Body') : undefined
        });

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers,
            body: response.data
        }, 'out');
    }
};
