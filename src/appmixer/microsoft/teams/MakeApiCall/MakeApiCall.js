'use strict';

const lib = require('../lib');
const commons = require('../../microsoft-commons');

module.exports = {

    async receive(context) {

        const { url, method, headers: headersKV, parameters: parametersKV, body } = context.messages.in.content;

        if (!url) {
            throw new context.CancelError('API Endpoint URL is required!');
        }
        if (!method) {
            throw new context.CancelError('HTTP Method is required!');
        }

        // The account's token goes with the request, so the target is pinned to the Graph origin.
        const targetUrl = lib.resolveApiUrl(context, url);

        const requestOptions = {
            method,
            url: targetUrl,
            headers: {
                ...lib.kvToObject(headersKV),
                'Authorization': `Bearer ${context.auth.accessToken}`
            }
        };

        if (body) {
            try {
                requestOptions.data = typeof body === 'object' ? body : JSON.parse(body);
            } catch (e) {
                throw new context.CancelError('Request Body must be valid JSON.');
            }
        }

        const queryParams = lib.kvToObject(parametersKV);
        if (Object.keys(queryParams).length > 0) {
            requestOptions.params = queryParams;
        }

        let response;
        try {
            response = await context.httpRequest(requestOptions);
        } catch (error) {
            throw commons.graphError(error);
        }

        return context.sendJson({
            status: response.status,
            headers: response.headers,
            body: response.data
        }, 'out');
    }
};
