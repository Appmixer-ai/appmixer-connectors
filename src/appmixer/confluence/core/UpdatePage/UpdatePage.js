'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { pageId, title, body, bodyFormat = 'storage', versionMessage } = context.messages.in.content;

        if (!pageId) {
            throw new context.CancelError('Page ID is required!');
        }
        if (!title && !body) {
            throw new context.CancelError('Provide a new Title, a new Body, or both.');
        }

        const pageUrl = lib.v2Url(context, `/pages/${encodeURIComponent(pageId)}`);

        // The update must carry the current version number + 1, and the full title and body.
        const { data: current } = await lib.request(context, {
            method: 'GET',
            url: pageUrl,
            params: { 'body-format': 'storage' }
        });

        const currentBody = current.body && current.body.storage;
        const payload = {
            id: String(current.id),
            status: 'current',
            title: title || current.title,
            body: body
                ? lib.toBody(context, body, bodyFormat)
                : { representation: 'storage', value: currentBody ? currentBody.value : '' },
            version: { number: ((current.version && current.version.number) || 0) + 1 }
        };
        if (versionMessage) {
            payload.version.message = versionMessage;
        }

        // https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/#api-pages-id-put
        let data;
        try {
            ({ data } = await lib.request(context, { method: 'PUT', url: pageUrl, data: payload }));
        } catch (err) {
            if (lib.errorStatus(err) === 409) {
                // Since 28 Sep 2026 a direct update in a space that requires publishing approval
                // returns 409, as does a concurrent edit that took the version number first.
                throw new context.CancelError(
                    'Confluence refused the update (409 Conflict). The space may require approval before ' +
                    'publishing, so pages there can only be changed through an approved draft, or the page ' +
                    'was changed by someone else at the same time. Details: ' +
                    JSON.stringify((err.response && err.response.data) || err.message)
                );
            }
            throw err;
        }

        return context.sendJson(lib.mapPage(data, lib.links(data).base), 'out');
    }
};
