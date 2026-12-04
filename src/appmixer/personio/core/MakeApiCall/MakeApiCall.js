'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { url, method = 'GET', parameters, body, headers } = context.messages.in.content;
        if (lib.isEmpty(url)) {
            throw new context.CancelError('API Endpoint Path is required!');
        }

        const requestUrl = lib.resolveApiUrl(context, url);
        let userHeaders;
        let query;
        try {
            userHeaders = lib.kvToObject(headers);
            query = lib.kvToObject(parameters);
        } catch (err) {
            throw new context.CancelError(err.message);
        }
        // The account's token and Personio's partner headers always win over user headers.
        for (const name of Object.keys(userHeaders)) {
            if (/^(authorization|x-personio-partner-id|x-personio-app-id)$/i.test(name)) {
                delete userHeaders[name];
            }
        }
        const data = lib.parseJsonInput(context, body, 'Request Body');

        const response = await lib.request(context, {
            method,
            url: requestUrl,
            params: query,
            headers: { ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}), ...userHeaders },
            data
        });

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers,
            body: response.data
        }, 'out');
    }
};
