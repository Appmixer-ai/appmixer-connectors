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

        const params = lib.kvToObject(parameters, context);
        const extraHeaders = lib.kvToObject(headers, context);
        // A body on GET/DELETE breaks the kept-alive connection; it is sent only where it belongs.
        const sendsBody = ['POST', 'PUT', 'PATCH'].includes(String(method).toUpperCase());
        const data = sendsBody ? lib.parseJsonInput(context, body, 'Request Body') : undefined;

        // The session token is attached to the request, so the target is pinned to the connected server.
        const send = async (session) => {
            const requestOptions = {
                method,
                url: lib.resolveApiUrl(context, url, session.siteId),
                headers: {
                    'Accept': 'application/json',
                    ...extraHeaders,
                    'X-Tableau-Auth': session.token
                }
            };
            if (Object.keys(params).length > 0) {
                requestOptions.params = params;
            }
            if (data !== undefined) {
                requestOptions.data = data;
            }
            return context.httpRequest(requestOptions);
        };

        // Tableau's error code and summary instead of a bare "Request failed with status code …".
        const withTableauMessage = (err) => {
            const message = lib.tableauErrorMessage(err);
            if (!message) {
                return err;
            }
            const error = new Error(message);
            error.response = err.response;
            return error;
        };

        let session = await lib.getSession(context);
        let response;
        try {
            response = await send(session);
        } catch (err) {
            // The session was ended (e.g. by another sign-in with the same token): sign in once more.
            if (!err.response || err.response.status !== 401) {
                throw withTableauMessage(err);
            }
            session = await lib.getSession(context, session.token);
            try {
                response = await send(session);
            } catch (retryErr) {
                throw withTableauMessage(retryErr);
            }
        }

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers,
            body: response.data
        }, 'out');
    }
};
