'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { url, method = 'GET', parameters, body, headers } = context.messages.in.content;
        if (lib.isEmpty(url)) {
            throw new context.CancelError('API Endpoint Path is required!');
        }
        if (lib.isEmpty(method)) {
            throw new context.CancelError('HTTP Method is required!');
        }

        // The tenant's token is attached to the request: the target is pinned to the API origin and /v2.
        const requestUrl = lib.resolveApiUrl(context, url);
        let userHeaders;
        let query;
        try {
            userHeaders = lib.kvToObject(headers);
            query = lib.kvToObject(parameters);
        } catch (err) {
            throw new context.CancelError(err.message);
        }
        // The account's token always wins over a user header.
        for (const name of Object.keys(userHeaders)) {
            if (/^authorization$/i.test(name)) {
                delete userHeaders[name];
            }
        }
        const data = lib.parseJsonInput(context, body, 'Request Body');
        const hasContentType = Object.keys(userHeaders).some(name => /^content-type$/i.test(name));
        if (data !== undefined && !hasContentType) {
            // Employee API v2 requires its media type on POST and PUT of employees and positions.
            const isEmployeePath = new URL(requestUrl).pathname.startsWith('/v2/employees');
            userHeaders['Content-Type'] = isEmployeePath ? lib.EMPLOYEE_MEDIA_TYPE : 'application/json';
        }

        const response = await lib.request(context, {
            method,
            url: requestUrl,
            params: query,
            headers: userHeaders,
            data
        });

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers,
            body: response.data
        }, 'out');
    }
};
