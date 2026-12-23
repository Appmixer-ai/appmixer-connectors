'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const { spaceId } = context.messages.in.content;

        if (!spaceId) {
            throw new context.CancelError('Space ID is required!');
        }

        // https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-space/#api-spaces-id-get
        const { data } = await lib.request(context, {
            method: 'GET',
            url: lib.v2Url(context, `/spaces/${encodeURIComponent(spaceId)}`),
            params: { 'description-format': 'plain' }
        });

        return context.sendJson(lib.mapSpace(data, lib.links(data).base), 'out');
    }
};
