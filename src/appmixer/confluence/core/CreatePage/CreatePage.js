'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { spaceId, title, body, bodyFormat = 'storage', parentId, status = 'current' } = context.messages.in.content;

        if (!spaceId) {
            throw new context.CancelError('Space ID is required!');
        }
        if (!title) {
            throw new context.CancelError('Title is required!');
        }

        const payload = { spaceId: String(spaceId), status, title };
        if (parentId) {
            payload.parentId = String(parentId);
        }
        if (body) {
            payload.body = lib.toBody(context, body, bodyFormat);
        }

        // https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/#api-pages-post
        const { data } = await lib.request(context, {
            method: 'POST',
            url: lib.v2Url(context, '/pages'),
            data: payload
        });

        return context.sendJson(lib.mapPage(data, lib.links(data).base), 'out');
    }
};
