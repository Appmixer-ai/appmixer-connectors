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

        // The account's credential is attached to the request, so the target is pinned to the
        // Sympa API origin: an absolute URL on another host would leak the API secret.
        let targetUrl = lib.resolveApiUrl(context, url);

        const params = lib.kvToObject(parameters);
        if (Object.keys(params).length > 0) {
            // OData option names keep their "$"; values are percent-encoded (spaces as %20).
            const parsed = new URL(targetUrl);
            const extra = lib.toQueryString(params).slice(1);
            parsed.search = parsed.search ? `${parsed.search.slice(1)}&${extra}` : extra;
            targetUrl = parsed.toString();
        }

        const data = lib.parseJsonInput(context, body, 'Request Body');
        const response = await lib.request(context, {
            method,
            url: targetUrl,
            headers: lib.kvToObject(headers),
            data
        });

        return context.sendJson({
            statusCode: response.status,
            headers: response.headers,
            body: response.data
        }, 'out');
    }
};
